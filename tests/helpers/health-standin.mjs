/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/health-standin.mjs
 *	@Date: 2026-12-25T22:00:00-08:00 (1798264800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T22:00:00-08:00 (1798264800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A stand-in for an extension that asks the server what is wrong with it (CLDMV/digby#18): its `ask` leaf calls
 * `server.findings` by the leaf's path, the way health does. The call runs as that package, which is what `callers` in the
 * server's manifest grants or refuses. The caller removes the scratch dir.
 */

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { RUNTIME_IMPORT, linkRuntime, scratchDir } from "@cldmv/rummage/testing";

/**
 * @param {string} packageName `@cldmv/digby-ext-<slug>`; its leaf mounts at `<slug>.ask`
 * @returns {string} the directory, a `composeTestHost` `packages` entry
 */
export function writeAsker(packageName) {
	const slug = packageName.slice("@cldmv/digby-ext-".length);
	const dir = scratchDir(`${slug}-asker-`);
	linkRuntime(dir);
	const files = {
		"package.json": JSON.stringify({ name: packageName, version: "0.0.1", type: "module", private: true, main: `./src/api/${slug}/${slug}.mjs` }, null, "\t") + "\n",
		"rummage.manifest.mjs": `export default {\n\tprotocol: { version: "1.0" },\n\ti18n: { prefix: "${slug}" }\n};\n`,
		[`src/api/${slug}/${slug}.mjs`]: "export function activate() {}\n\nexport function deactivate() {}\n",
		[`src/api/${slug}/ask.mjs`]: `import { self } from ${RUNTIME_IMPORT};\n\nexport default async function ask() {\n\treturn self.host.callback.call("@cldmv/digby-ext-server", "server.findings");\n}\n`
	};
	for (const [rel, body] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
		writeFileSync(path.join(dir, rel), body);
	}
	return dir;
}

/** @param {string} dir one built by {@link writeAsker} */
export function removeAsker(dir) {
	rmSync(dir, { recursive: true, force: true });
}
