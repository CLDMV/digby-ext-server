/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/running.test.vitest.mjs
 *	@Date: 2026-12-25T19:37:01-08:00 (1798256221)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T19:37:01-08:00 (1798256221)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The running engine (CLDMV/digby#13, slice S10): made at the start over the pushed snapshots, one at a time, and
 * gone at the stop.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wire } from "./helpers/codec.mjs";
import { createResolver } from "./helpers/resolver.mjs";
import { ask, surfaceOf } from "./helpers/server-env.mjs";
import { classifier } from "./helpers/snapshots.mjs";
import { indexOf } from "./helpers/s3-zones.mjs";
import { example } from "./helpers/s3-example.mjs";
import { clearPointers, setCurrent } from "../src/lib/state.mjs";

const load = () => import("../src/lib/running.mjs");

beforeEach(() => {
	setCurrent("views", classifier());
	setCurrent("zones", indexOf([example()]));
});
afterEach(async () => {
	vi.useRealTimers();
	(await load()).stop();
	clearPointers();
});

describe("running", () => {
	it("is null before the start and after the stop, and a second stop is nothing", async () => {
		const { start, stop, running } = await load();
		expect(running()).toBeNull();
		const engine = start({ wire });
		expect(running()).toBe(engine);
		stop();
		stop();
		expect(running()).toBeNull();
	});

	it("reads the pointers of now", async () => {
		const { start } = await load();
		clearPointers();
		const engine = start({ wire });
		expect(engine.status().ready).toBe(false);
		setCurrent("views", classifier());
		setCurrent("zones", indexOf([example()]));
		expect(engine.status().ready).toBe(true);
		expect(await ask(engine)).toMatchObject({ rcode: 0 });
	});

	it("a second start stops the first engine", async () => {
		const { start, running } = await load();
		const first = start({ wire });
		const second = start({ wire });
		expect(running()).toBe(second);
		expect(second).not.toBe(first);
		expect(await ask(first)).toBeNull();
		expect(await ask(second)).not.toBeNull();
	});

	it("stamps a server cookie with the time in Unix seconds", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(1_790_000_123_456);
		const { start } = await load();
		const engine = start({ wire });
		const sent = [];
		const receive = engine.open({ listener: "lan", transport: "udp", send: (bytes) => (sent.push(bytes), true) });
		const options = [{ code: 10, client: new Uint8Array(8).fill(7), server: null }];
		await receive(wire.encode({ id: 1, flags: { qr: false, opcode: 0, rd: true }, rcode: 0, questions: [{ name: "localhost.", type: 1, class: 1 }], edns: { udpSize: 1232, version: 0, dnssecOk: false, z: 0, options } }), { address: "10.0.10.50", port: 40000 }, { address: "10.0.10.11", port: 53 });
		const server = wire.decode(sent[0]).edns.options.find((option) => option.code === 10).server;
		expect(new DataView(server.buffer, server.byteOffset).getUint32(4)).toBe(1_790_000_123);
	});

	it("after the stop nothing is sent for a query that waited, and no timer is left", async () => {
		vi.useFakeTimers();
		const { start, stop } = await load();
		const resolver = createResolver();
		const held = resolver.hold("www.example.net.");
		const engine = start({ wire, resolve: resolver.resolve });
		const sent = [];
		const receive = engine.open({ listener: "lan", transport: "udp", send: (bytes) => (sent.push(bytes), true) });
		const waiting = receive(wire.encode({ id: 1, flags: { qr: false, opcode: 0, rd: true }, rcode: 0, questions: [{ name: "www.example.net.", type: 1, class: 1 }], edns: null }), { address: "10.0.10.50", port: 40000 }, { address: "10.0.10.11", port: 53 });
		expect(vi.getTimerCount()).toBeGreaterThan(0);
		stop();
		expect(vi.getTimerCount()).toBe(0);
		held.release();
		await waiting;
		expect(sent).toEqual([]);
	});

	it("a wire surface that lacks a leaf is named and leaves no engine", async () => {
		const { start, running } = await load();
		expect(() => start({ wire: surfaceOf(wire, { encode: undefined }) })).toThrow(/encode/);
		expect(running()).toBeNull();
	});
});
