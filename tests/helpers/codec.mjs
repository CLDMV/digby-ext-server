/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/codec.mjs
 *	@Date: 2026-12-22T23:00:00-08:00 (1797922800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T23:00:00-08:00 (1797922800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The REAL wire codec for the engine suites: the wire extension's api tree, composed eagerly through
 * slothlet the way the ext-host composes it, and captured into the engine's seam with `setWire`. The realness guard
 * refuses a stand-in, so a suite that imports this file cannot degrade to shape-only answers.
 */

import { createRequire } from "node:module";
import path from "node:path";
import { setWire } from "../../src/lib/engine/codec.mjs";

const req = createRequire(import.meta.url);
const wireRoot = path.dirname(req.resolve("@cldmv/digby-ext-wire/package.json"));
// This package declares no slothlet dependency; resolve it the way rummage does (its own copy).
const slothlet = (await import(createRequire(req.resolve("@cldmv/rummage/package.json")).resolve("@cldmv/slothlet"))).default;
const api = await slothlet({ base: path.join(wireRoot, "src", "api"), mode: "eager" });

// A stand-in answers rdata.encode with text; the real codec answers wire bytes (an A's address is four octets).
const probe = api.wire.rdata.encode(api.wire.constants.type().A, { address: "192.0.2.1" });
if (!(probe instanceof Uint8Array) || probe.length !== 4 || probe[0] !== 192 || probe[3] !== 1) {
	throw new Error(`codec helper: the captured surface is not the wire codec (rdata.encode answered ${probe})`);
}
setWire(api.wire);

/** The composed wire surface (`self.wire` as a consumer sees it). */
export const wire = api.wire;
