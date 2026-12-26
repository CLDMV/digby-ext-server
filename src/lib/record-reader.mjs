/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/record-reader.mjs
 *	@Date: 2026-12-25T19:38:10-08:00 (1798256290)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T19:38:10-08:00 (1798256290)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The one reader of a stored record (CLDMV/digby#13, slice S10): marked when the record changes, read at the job's next
 * turn. A read that fails, or rows that are refused, leave what was applied; it is tried again 5 s later, or at once when marked.
 */

/** The wait after a read that failed, in milliseconds. */
const RETRY = 5000;

/**
 * @param {object} options
 * @param {() => Promise<object[]>} options.query the record's rows
 * @param {(rows: object[]) => any} options.read what the rows say; it throws on rows that can't be used
 * @param {(value: any) => (void|Promise<void>)} options.apply
 * @param {() => number} [options.now] monotonic milliseconds
 * @param {(line: string) => void} options.warn called once for each different cause
 * @returns {Readonly<{ mark: () => void, run: () => Promise<void>, state: () => { error: null|{ code: string, field: string|null }, current: boolean } }>}
 *   `current`: what is applied is what the record said at the last look, and no read is due or under way
 */
export function createRecordReader({ query, read, apply, now = () => performance.now(), warn }) {
	let due = true;
	let retryAt = Infinity;
	/** The read under way: two are never made beside each other. */
	let reading = null;
	let error = null;
	let warned = null;

	async function turn() {
		// cleared before the read, so that a mark made during it counts for the next turn
		due = false;
		retryAt = Infinity;
		try {
			await apply(read(await query()));
			error = null;
			warned = null;
		} catch (err) {
			error = { code: typeof err?.code === "string" ? err.code : "UNKNOWN", field: typeof err?.field === "string" ? err.field : null };
			retryAt = now() + RETRY;
			const cause = error.code === "UNKNOWN" ? String(err?.message ?? err) : `${error.code} ${error.field}`;
			if (cause !== warned) {
				warned = cause;
				warn(`the record can't be used: ${err?.message ?? err}`);
			}
		}
	}

	return Object.freeze({
		mark() {
			due = true;
		},
		run() {
			if (reading === null) {
				if (!due && now() < retryAt) return Promise.resolve();
				reading = turn().finally(() => (reading = null));
			}
			return reading;
		},
		state: () => ({ error: error === null ? null : { ...error }, current: error === null && !due && reading === null })
	});
}
