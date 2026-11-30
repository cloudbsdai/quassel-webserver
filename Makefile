# SPDX-License-Identifier: BSD-2-Clause
# Fork of magne4000/quassel-webserver: a thin wrapper over the upstream Node build.
# Portable for GNU make and bmake (see skill project-makefile-contract).

UPSTREAM_BUILD = npm install && npm run build:css && npm test
YES = 0
JSON = 0
REPO_PURPOSE = fork

help:
	@printf '%s\n' \
		"purpose: $(REPO_PURPOSE)" \
		"Targets (same names on every OS):" \
		"  make purpose    print REPO_PURPOSE (for machines)" \
		"  make help       this message (default)" \
		"  make preflight  report missing tools (JSON=1 for --json)" \
		"  make build      regenerate the theme css (npm run build:css)" \
		"  make test       run the tests (node --test)" \
		"" \
		"Upstream build: $(UPSTREAM_BUILD)" \
		"Switches: JSON=1 makes preflight write the --json contract."

.PHONY: help purpose preflight build test

purpose:
	@printf '%s\n' "$(REPO_PURPOSE)"

preflight:
	@if [ "$(JSON)" = 1 ]; then \
		sh preflight.sh --json --purpose "$(REPO_PURPOSE)" node npm; \
	else \
		sh preflight.sh --purpose "$(REPO_PURPOSE)" node npm; \
	fi

build:
	@npm run build:css

test:
	@npm test
