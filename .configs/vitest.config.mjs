/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: .configs/vitest.config.mjs
 *	@Date: 2026-11-21T23:17:53-08:00 (1795331873)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-20T15:08:22-08:00 (1797808102)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import path from "node:path";

// Anchor the project root to the package directory so include/exclude work no
// matter what cwd vitest is invoked from.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export default defineConfig({
	root,
	test: {
		include: ["tests/**/*.test.vitest.mjs"],
		exclude: ["node_modules"],
		environment: "node",
		// Inline slothlet and rummage so composed leaves are attributed in coverage (see slothlet docs/TESTING.md, "The fix: inline slothlet in your test config").
		server: { deps: { inline: [/@cldmv\/slothlet/, /@cldmv\/rummage/] } },
		testTimeout: 30000,
		// "dot" keeps CI logs to one character per test file instead of a full
		// "RUN vX.Y.Z" + per-file pass/fail block for every file — vitest's
		// non-interactive fallback (no TTY to redraw) otherwise reprints that
		// whole block per file on top of the final aggregate summary, which
		// dominates the log on a suite this size. The final "Test Files X
		// passed" / "Tests Y passed" summary is unaffected — every built-in
		// reporter prints it regardless of per-test verbosity.
		reporters: ["dot"],
		coverage: {
			provider: "custom",
			// rummage's shared provider (CLDMV/rummage#1154): the v8 provider with slothlet's instance query kept out of the coverage keys — the code that ran stays the map's source, so a leaf that imports other files keeps its real per-line counts (see rummage docs/testing.md, "Coverage of composed leaves").
			customProviderModule: fileURLToPath(import.meta.resolve("@cldmv/rummage/testing/coverage-provider")),
			include: ["src/**"],
			exclude: ["**/*.json"],
			reporter: ["text", "html", "json-summary", "json"]
		}
	}
});
