/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/codec.mjs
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
 * @fileoverview The captured wire surface the engine reads. The engine never imports the codec: the root leaf's
 * `activate()` reads `self.wire` and hands it to {@link setWire}, and everything else asks {@link wire} for it.
 */

/** Every leaf the engine calls, as a dotted path on the surface. */
const REQUIRED = [
	"decode",
	"encode",
	"errors.is",
	"framer.create",
	"tcp.frame",
	"constants.type",
	"constants.class",
	"constants.rcode",
	"constants.opcode",
	"constants.edns.option",
	"record.format",
	"domain.canonical",
	"type.parse",
	"type.mnemonic"
];

/** The captured surface, or null before the first capture. */
let surface = null;

/**
 * Capture the wire surface. A surface that is missing a leaf, or has a non-function where a leaf belongs, is refused
 * before the current one is replaced.
 * @param {object} wire - the wire extension's composed surface (`self.wire`)
 * @throws {Error} code BAD_WIRE
 */
export function setWire(wire) {
	if (wire === null || typeof wire !== "object") {
		const err = new Error(`setWire: the wire surface must be an object, got ${wire === null ? "null" : typeof wire}`);
		err.code = "BAD_WIRE";
		throw err;
	}
	const missing = [];
	for (const path of REQUIRED) {
		let node = wire;
		for (const part of path.split(".")) node = node?.[part];
		if (typeof node !== "function") missing.push(path);
	}
	if (missing.length > 0) {
		const err = new Error(`setWire: the wire surface is missing or mistyped: ${missing.join(", ")}`);
		err.code = "BAD_WIRE";
		err.field = missing[0];
		throw err;
	}
	surface = wire;
}

/**
 * The captured surface.
 * @returns {object}
 * @throws {Error} code WIRE_NOT_READY before the first capture
 */
export function wire() {
	if (surface === null) {
		const err = new Error("the wire surface has not been captured yet: activate has not run");
		err.code = "WIRE_NOT_READY";
		throw err;
	}
	return surface;
}
