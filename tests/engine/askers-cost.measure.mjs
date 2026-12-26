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
 * @fileoverview What the list of who asks costs (CLDMV/digby#113, row A25): a question on a full table, one of a public address, a new
 * views snapshot over 1,024 entries, making room in a full table, and the memory of one. Run with
 * `node --expose-gc tests/engine/askers-cost.measure.mjs`; timing doesn't belong in the rows. Over a limit it ends with exit 1.
 */

import { machineNetworks } from "../../src/lib/askers-now.mjs";
import { inRange, parseAddress, parseRange } from "../../src/lib/engine/address.mjs";
import { createAskers } from "../../src/lib/engine/askers.mjs";
import { createNear } from "../../src/lib/engine/near.mjs";
import { wire } from "../helpers/codec.mjs";

const clock = { now: () => performance.now(), wall: () => Date.now() / 1000 };
const HOME = { view: "home", recursion: true, internal: true, isLan: true };
/** The most each may cost. A reply from the store of bodies may take 50 microseconds, so a question's count is a small part of it. */
const LIMITS = { askedMicroseconds: 2, publicMicroseconds: 5, newSnapshotMs: 10, roomMs: 10, bytes: 1_048_576 };
// it reads the address and tries 24 networks, about what the compiled views do
const networks = Array.from({ length: 24 }, (_, n) => parseRange(`10.1.${n}.0/24`));
const snapshot = () => ({
	classify: (address) => {
		const octets = parseAddress(address);
		return networks.some((network) => inRange(octets, network)) ? { ...HOME, view: "other" } : { ...HOME };
	}
});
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

// a public address is never kept, so each of its questions is looked at anew
const real = createAskers({ near: createNear({ standard: (octets) => wire.address.standard(octets), own: machineNetworks, clock }), views: () => held.views, clock });
const PUBLIC = { view: "public", recursion: true, internal: false, isLan: false };
const away = [parseAddress("203.0.113.9"), parseAddress("2001:db8::9")];
time(200_000, (i) => real.asked(away[i & 1], "lan", PUBLIC));
const stranger = time(1_000_000, (i) => real.asked(away[i & 1], "lan", PUBLIC));

// a full table and one address more, a minute after the last time
let minute = 0;
const full = createAskers({ near: () => true, views: () => held.views, clock: { now: () => minute * 60_000, wall: () => minute * 60 } });
let next = 0;
const fresh = () => full.asked(Uint8Array.of(10, (next >> 16) & 255, (next >> 8) & 255, next++ & 255), "lan", HOME);
let room = 0;
const TIMES = 50;
for (let i = 0; i < TIMES; i++) {
	while (full.size().kept < 1024) fresh();
	minute++;
	room += time(1, fresh);
	if (full.size().kept !== 513) throw new Error(`room was not made: ${full.size().kept}`);
}

const cost = { publicMicroseconds: +(stranger * 1000).toFixed(3), askedMicroseconds: +(asked * 1000).toFixed(3), newSnapshotMs: +settled.toFixed(3), roomMs: +(room / TIMES).toFixed(3), strangersMs: +looked.toFixed(3), bytes: memory };
console.log(JSON.stringify({ kept: askers.size().kept, ...cost }));
const over = Object.entries(LIMITS).filter(([what, limit]) => !(cost[what] <= limit));
if (askers.size().kept !== 1024) over.push(["kept", 1024]);
for (const [what, limit] of over) console.log(`ASKERS COST TOO HIGH: ${what} ${cost[what]}, limit ${limit}`);
if (over.length > 0) process.exit(1);
console.log("ASKERS COST ok");
