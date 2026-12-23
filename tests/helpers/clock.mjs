/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/clock.mjs
 *	@Date: 2026-12-22T23:00:06-08:00 (1798009206)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T23:00:06-08:00 (1798009206)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A fake clock for the engine's tests (CLDMV/digby#13, section 3.1): `now()` in monotonic milliseconds,
 * `wall()` in Unix seconds, `timers` with the shape of `setTimeout` and `clearTimeout`, and `advance(ms)`, which fires
 * the due timers in order and leaves the clock at the target time.
 */

/**
 * @param {{ now?: number, wall?: number }} [start] `now` in ms, `wall` in Unix seconds at that moment
 * @returns {{ now: () => number, wall: () => number, timers: { set: Function, clear: Function }, advance: (ms: number) => void, pending: () => number }}
 */
export function createClock({ now: startNow = 1000, wall: startWall = 1_790_000_000 } = {}) {
	let now = startNow;
	let next = 1;
	/** @type {Map<number, { at: number, fn: Function }>} */
	const timers = new Map();

	const clock = {
		now: () => now,
		wall: () => Math.floor(startWall + (now - startNow) / 1000),
		timers: {
			set(fn, ms) {
				const id = next++;
				timers.set(id, { at: now + ms, fn });
				return id;
			},
			clear(id) {
				timers.delete(id);
			}
		},
		advance(ms) {
			const target = now + ms;
			for (;;) {
				let due = null;
				for (const [id, timer] of timers) if (timer.at <= target && (due === null || timer.at < due.timer.at)) due = { id, timer };
				if (due === null) break;
				timers.delete(due.id);
				now = Math.max(now, due.timer.at);
				due.timer.fn();
			}
			now = target;
		},
		pending: () => timers.size
	};
	return clock;
}
