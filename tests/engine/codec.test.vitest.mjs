/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/codec.test.vitest.mjs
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
 * @fileoverview S2: the codec capture. `setWire` checks the shape of the surface it is given, refuses a wrong one without
 * replacing the current one, and `wire()` refuses before anything was captured.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { wire as realWire } from "../helpers/codec.mjs";

const PATH = "../../src/lib/engine/codec.mjs";

async function fresh() {
	vi.resetModules();
	return import(PATH);
}

const LEAVES = [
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

/** A plain surface made of the real leaves, with one removed or replaced. */
function surface(skip, replacement) {
	const out = {};
	for (const leaf of LEAVES) {
		let value = realWire;
		for (const part of leaf.split(".")) value = value[part];
		if (leaf === skip && replacement === undefined) continue;
		if (leaf === skip) value = replacement;
		let node = out;
		const parts = leaf.split(".");
		for (const part of parts.slice(0, -1)) node = node[part] ??= {};
		node[parts.at(-1)] = value;
	}
	return out;
}

describe("S2 codec capture", () => {
	let codec;
	beforeEach(async () => {
		codec = await fresh();
	});

	it("wire() before any capture throws WIRE_NOT_READY", () => {
		expect(() => codec.wire()).toThrow(expect.objectContaining({ code: "WIRE_NOT_READY" }));
	});

	it("the real surface is accepted and handed back", () => {
		const plain = surface();
		codec.setWire(plain);
		expect(codec.wire()).toBe(plain);
		codec.setWire(realWire);
		expect(codec.wire()).toBe(realWire);
	});

	it("each leaf the engine needs is checked, and a refusal names it", () => {
		for (const leaf of LEAVES) {
			expect(() => codec.setWire(surface(leaf)), leaf).toThrow(expect.objectContaining({ code: "BAD_WIRE", message: expect.stringContaining(leaf) }));
			expect(() => codec.setWire(surface(leaf, "not a function")), leaf).toThrow(expect.objectContaining({ code: "BAD_WIRE" }));
		}
	});

	it("no refusal message names a function", () => {
		for (const bad of [surface("encode"), null, 3]) {
			let message = "";
			try {
				codec.setWire(bad);
			} catch (err) {
				message = err.message;
			}
			expect(message).not.toBe("");
			expect(message).not.toContain("setWire");
		}
	});

	it("a refused capture leaves the previous surface in place", () => {
		const good = surface();
		codec.setWire(good);
		expect(() => codec.setWire(surface("encode"))).toThrow(expect.objectContaining({ code: "BAD_WIRE" }));
		expect(codec.wire()).toBe(good);
	});

	it("something that is not an object is refused", () => {
		for (const value of [null, undefined, 3, "wire"]) expect(() => codec.setWire(value)).toThrow(expect.objectContaining({ code: "BAD_WIRE" }));
	});
});
