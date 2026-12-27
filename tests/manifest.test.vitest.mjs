/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/manifest.test.vitest.mjs
 *	@Date: 2026-11-21T23:17:53-08:00 (1795331873)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-20T15:08:25-08:00 (1797808105)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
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
		// The grant: the compiled classifier arrives only from @cldmv/digby-ext-views. The entry is relative to the
		// package's OWN mount — the slug ("snapshot.set"), not the placement path: rummage resolves it as
		// mountPathOf(ext) + "." + entry (extension-host.md:330, the drive.scope form — "drive.scope" sits on the
		// registrant whose leaf is project.drive.scope). "server.snapshot.set" would open server.server.snapshot.set,
		// a leaf that does not exist, and nothing refuses it at boot. Nothing is public — the query path that will
		// read the pointer is the server's own lib, never a published leaf.
		expect(manifest.callers).toEqual({ "snapshot.set": ["@cldmv/digby-ext-views"], "snapshot.zones.set": ["@cldmv/digby-ext-zones"], "snapshot.zones.hold": ["@cldmv/digby-ext-zones"], "snapshot.zones.release": ["@cldmv/digby-ext-zones"], "names.kept": ["@cldmv/digby-ext-zones"], "askers.leaving": ["@cldmv/digby-ext-views"], findings: ["@cldmv/digby-ext-health"], "snapshot.served": ["@cldmv/digby-ext-views"] });
		expect(manifest.public).toBeUndefined();
	});
});
