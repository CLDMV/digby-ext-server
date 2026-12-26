/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/askers-cost.measure.mjs
 *	@Date: 2026-12-25T21:39:05-08:00 (1798263545)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T21:39:05-08:00 (1798263545)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What the list of who asks costs (CLDMV/digby#113, row A25): a question on a full table, a new views snapshot over
 * 1,024 entries, and the memory of a full table. Run with `node --expose-gc tests/engine/askers-cost.measure.mjs`; timing doesn't
 * belong in the rows. It only prints.
 */

import { parseAddress } from "../../src/lib/engine/address.mjs";
import { createAskers } from "../../src/lib/engine/askers.mjs";

const clock = { now: () => performance.now(), wall: () => Date.now() / 1000 };
const HOME = { view: "home", recursion: true, internal: true, isLan: true };
const snapshot = () => ({ classify: () => ({ ...HOME }) });
const clients = Array.from({ length: 1024 }, (_, n) => parseAddress(n % 2 === 0 ? `10.0.${20 + (n >> 8)}.${n & 255}` : `2001:db8::${n.toString(16)}`));

const held = { views: snapshot() };
globalThis.gc?.();
const before = process.memoryUsage().heapUsed;
const askers = createAskers({ near: () => true, views: () => held.views, clock });
for (const octets of clients) askers.asked(octets, "lan", HOME);
globalThis.gc?.();
const memory = process.memoryUsage().heapUsed - before;

const time = (times, fn) => {
	const begun = performance.now();
	for (let i = 0; i < times; i++) fn(i);
	return (performance.now() - begun) / times;
};
time(200_000, (i) => askers.asked(clients[i & 1023], "lan", HOME));
const asked = time(1_000_000, (i) => askers.asked(clients[i & 1023], "lan", HOME));
const settled = time(20, () => {
	held.views = snapshot();
	askers.strangers();
});
const looked = time(200, () => askers.strangers());

console.log(JSON.stringify({ kept: askers.size().kept, askedMicroseconds: +(asked * 1000).toFixed(3), newSnapshotMs: +settled.toFixed(3), strangersMs: +looked.toFixed(3), bytes: memory }));
