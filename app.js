import express from 'express';
import path from "node:path";
import { fileURLToPath } from 'node:url';
import fs from "node:fs";
import untildify from "untildify";
import pjson from './package.json' with { type: 'json' };
import { Command } from 'commander';
import { Settings } from "./lib/utils.js";
import { WS } from "./ws.js";
import { httpsRedirectTarget, fallbackHostFor, isSafeHost, DEFAULT_HTTPS_PORT } from "./lib/redirect.js";
import * as httpolyglot from '@httptoolkit/httpolyglot';
import http from "node:http";
import { router } from "./routes/index.js";
import favicon from "serve-favicon";
import bodyParser from "body-parser";
import cookieParser from "cookie-parser";
import logger from 'morgan';
import { importMetaResolve } from 'resolve-esm';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function redirectToHttps(opts) {
    return function (req, res, next) {
        if (!req.secure) {
            // Never reflect an unvalidated Host header; webserver.redirectHost replaces it entirely
            const fallback = fallbackHostFor(opts.listen, opts.port);
            return res.redirect(httpsRedirectTarget(req.headers.host, req.url, fallback, opts.redirectHost));
        }
        next();
    };
}

function notFoundHandler(req, res, next) {
    const err = new Error('Not Found');
    err.status = 404;
    next(err);
}

// No stacktraces are leaked to the user, in any environment.
function errorHandler(err, req, res, next) {
    res.status(err.status || 500)
        .send({
            status: err.status || 500,
            message: err.message
        });
}

function sendResolved(specifier) {
    return function (req, res) {
        res.sendFile(importMetaResolve(specifier).replace('file://', '/'));
    };
}

export class QuasselWebserverApp {
    constructor() {
        const program = new Command();
        program.version(pjson.version);
        program
            .option('-c, --config <value>', 'Path to configuration file', undefined)
            .option('-s, --socket <path>', 'listen on local socket. If this option is set, --listen, --port and --mode are ignored', undefined)
            .option('-l, --listen <value>', 'listening address [0.0.0.0]', undefined)
            .option('-p, --port <value>', 'http(s) port to use [64080|64443]', Number.parseInt)
            .option('-m, --mode <value>', 'http mode (http|https) [https]', undefined)
            .parse(process.argv);

        this.opts = program.opts()

        this.settings = new Settings();
        this.settings.init(true, this.opts.config).then(() => {
            if (this.settings.val.webserver) {
                if (this.settings.val.webserver.socket && !this.opts.socket) {
                    this.opts.socket = untildify(this.settings.val.webserver.socket);
                }
                if (this.settings.val.webserver.listen && !this.opts.listen) {
                    this.opts.listen = this.settings.val.webserver.listen;
                }
                if (this.settings.val.webserver.port && !this.opts.port) {
                    this.opts.port = this.settings.val.webserver.port;
                }
                if (this.settings.val.webserver.mode && !this.opts.mode) {
                    this.opts.mode = this.settings.val.webserver.mode;
                }
            }

            this.app = express();
            this.app.locals.settings = this.settings;
            this.run();
        })
    }

    run() {
        const server = this.createServer();
        this.validatePrefixpath();
        this.configureViews();
        this.configureMiddleware();
        this.configureStaticAndRoutes();
        this.configureErrorHandlers();
        this.startListening(server);
    }

    createServer() {
        if (this.opts.socket) {
            this.app.set('socket', path.normalize(this.opts.socket));
            return http.createServer(this.app);
        }
        if (!this.opts.mode) this.opts.mode = 'https';
        let server = null;
        if (this.opts.mode === 'http') {
            server = this.createHttpServer();
        } else if (this.opts.mode === 'https') {
            server = this.createHttpsServer();
        } else {
            console.log(' Invalid mode \'' + this.opts.mode + '\'');
            process.exit(5);
        }

        if (!this.opts.listen) this.opts.listen = process.env.HOST || '';
        this.app.set('port', this.opts.port);
        this.app.set('host', this.opts.listen);
        this.app.set('socket', false);
        return server;
    }

    createHttpServer() {
        if (!this.opts.port) this.opts.port = 64080;
        return http.createServer(this.app);
    }

    createHttpsServer() {
        this.validateRedirectHost();
        const keyPath = path.join(__dirname, 'ssl/key.pem');
        const certPath = path.join(__dirname, 'ssl/cert.pem');
        if (!fs.existsSync(keyPath)) {
            console.log(' ! ssl/key.pem is mandatory in order to run with SSL');
            process.exit(1);
        }
        if (!fs.existsSync(certPath)) {
            console.log(' ! ssl/cert.pem is mandatory in order to run with SSL');
            process.exit(2);
        }
        const options = {
            key: fs.readFileSync(keyPath, { encoding: 'utf8' }),
            cert: fs.readFileSync(certPath, { encoding: 'utf8' })
        };
        // The redirect needs the final port, so settle it before registering the middleware
        if (!this.opts.port) this.opts.port = DEFAULT_HTTPS_PORT;
        // httpolyglot calls requestListener.bind(): on an express app that is the BIND route method, so wrap it
        const server = httpolyglot.createServer(options, (req, res) => this.app(req, res));
        this.app.use(redirectToHttps(this.opts));
        return server;
    }

    // webserver.redirectHost (optional host[:port]) replaces the Host header in the https redirect.
    // It only matters in https mode, so http and socket mode never look at it.
    validateRedirectHost() {
        const redirectHost = this.settings.val.webserver?.redirectHost;
        if (redirectHost === null || redirectHost === undefined || redirectHost === '') return;
        if (!isSafeHost(redirectHost)) {
            console.log(' webserver.redirectHost must be a host name or IP address with an optional port, like chat.example.org:8443');
            process.exit(6);
        }
        this.opts.redirectHost = redirectHost;
    }

    // check that prefixpath does not contain ../, and it starts with / if not empty
    validatePrefixpath() {
        const prefixpath = this.settings.val.prefixpath;
        if (prefixpath.length === 0) return;
        if (prefixpath.includes('../')) {
            console.log(' ../ forbidden in prefixpath setting');
            process.exit(3);
        }
        if (prefixpath[0] !== '/') {
            console.log(' prefixpath setting must begin with a leading /');
            process.exit(4);
        }
    }

    // view engine setup
    configureViews() {
        this.app.set('views', path.join(__dirname, 'views'));
        this.app.set('view engine', 'pug');
        this.app.set('view options', {
            layout: false
        });
    }

    configureMiddleware() {
        this.app.use(favicon(path.join(__dirname, 'public', 'favicon.ico')));
        this.app.use(logger('dev'));
        this.app.use(bodyParser.json());
        this.app.use(bodyParser.urlencoded({ extended: true }));
        this.app.use(cookieParser());
    }

    configureStaticAndRoutes() {
        this.app.get(this.settings.prefix('/javascripts/libquassel.js'),
            sendResolved('libquassel/dist/libquassel.js'));
        this.app.get(this.settings.prefix('/javascripts/libquassel.js.map'),
            sendResolved('libquassel/dist/libquassel.js.map'));
        this.app.use(this.settings.val.prefixpath || '/', express.static(path.join(__dirname, 'public')));
        this.app.use(this.settings.prefix('/'), router);
    }

    configureErrorHandlers() {
        // catch 404 and forward to the error handler
        this.app.use(notFoundHandler);
        this.app.locals.dev = this.app.get('env') === 'development';
        this.app.use(errorHandler);
    }

    startListening(server) {
        if (server == null) {
            console.log('server instance could not be determined');
            process.exit(5);
        }
        const socket = this.app.get('socket');
        // Over https every websocket must itself arrive over TLS. A local socket is always plain http behind a proxy.
        WS(server, this.settings, { requireTls: !socket && this.opts.mode === 'https' });

        if (socket) {
            this.listenOnSocket(server, socket);
        } else {
            this.listenOnPort(server);
        }
    }

    listenOnSocket(server, socket) {
        const gracefulExit = () => server.close();
        process.on('SIGINT', gracefulExit).on('SIGTERM', gracefulExit);

        // Create the socket owner+group only (0660) from the start: the group must contain the reverse
        // proxy user. A umask of 0o117 makes bind() create it that way, so it is never briefly wider.
        // The umask is process wide, so put the previous one back as soon as the socket exists or listening fails.
        const previousUmask = process.umask(0o117);
        let restored = false;
        const restoreUmask = () => {
            if (restored) return;
            restored = true;
            process.umask(previousUmask);
        };
        server.once('error', (err) => {
            restoreUmask();
            throw err;
        });
        server.listen(socket, function () {
            restoreUmask();
            console.log('quassel-webserver listening on local socket', socket);
        });
    }

    listenOnPort(server) {
        const _opts = this.opts;
        server.listen(this.app.get('port'), this.app.get('host'), function () {
            console.log('quassel-webserver listening for', _opts.mode, 'connections on port', server.address().port);
        });
    }
}

export const webserver = new QuasselWebserverApp();
