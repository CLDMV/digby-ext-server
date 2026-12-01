/**
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: /tests/manifest.test.vitest.mjs
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import manifest from "../rummage.manifest.mjs";

describe("rummage.manifest.mjs", () => {
	it("declares the extension protocol and the i18n prefix", () => {
		expect(manifest.protocol).toEqual({ version: "1.0" });
		expect(manifest.i18n).toEqual({ prefix: "server" });
	});

	it("requires the wire extension — the codec moved there (CLDMV/digby#42)", () => {
		expect(manifest.requires).toEqual(["@cldmv/digby-ext-wire"]);
	});

	it("requires only packages the package.json declares — a dropped dependency must fail here, not at a fresh install", () => {
		const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
		for (const name of manifest.requires ?? []) {
			expect(pkg.dependencies ?? {}, `manifest requires '${name}', which package.json 'dependencies' does not declare — the link left in node_modules hides it until a fresh install`).toHaveProperty(name);
		}
	});

	it("opens snapshot.set only to the views extension, and nothing is public (CLDMV/digby#63)", () => {
		// The §12.1 grant: the compiled classifier arrives only from @cldmv/digby-ext-views; the leaf path is the
		// package's mount segment then the leaf path (extension-host.md:330, the drive.scope form). Nothing is
		// public — the query path that will read the pointer is the server's own lib, never a published leaf.
		expect(manifest.callers).toEqual({ "server.snapshot.set": ["@cldmv/digby-ext-views"] });
		expect(manifest.public).toBeUndefined();
	});
});
