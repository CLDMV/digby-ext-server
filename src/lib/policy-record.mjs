/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/policy-record.mjs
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
 * @fileoverview The policy record, `server-policy` (CLDMV/digby#13, slice S10): which of a row's fields are the policy, and the reader
 * that gives them to the engine. The record keeps what was written; the defaults are filled in by the engine.
 */

import { defaults, readPolicy } from "./engine/policy.mjs";
import { createRecordReader } from "./record-reader.mjs";

/** The top level of the policy. */
const SECTIONS = Object.keys(defaults);

/** The sections a row holds, without the row's other fields. */
const sectionsOf = (row) => Object.fromEntries(SECTIONS.filter((section) => row?.[section] !== undefined).map((section) => [section, row[section]]));

/**
 * The policy a row holds: its sections, checked, with no default filled in.
 * @param {object} row
 * @returns {object}
 * @throws {Error&{code:"BAD_POLICY",field:string}}
 */
export function policyOf(row) {
	const given = sectionsOf(row);
	readPolicy(given);
	return given;
}

/**
 * Check a write: every written field is a section of the policy, and the record as it would be still passes.
 * @param {object|null} current the stored row, or null
 * @param {object} fields what is written
 * @throws {Error&{code:"BAD_POLICY",field:string}}
 */
export function checkWrite(current, fields) {
	const { key: _, ...written } = fields;
	readPolicy({ ...sectionsOf(current), ...written });
}

/**
 * @param {object} options `query`, `apply`, `now` and `warn` as {@link createRecordReader} takes them
 * @returns {Readonly<{ mark: () => void, run: () => Promise<void>, state: () => { source: "default"|"record", error: object|null, current: boolean } }>}
 */
export function createPolicyReader({ query, apply, now, warn }) {
	/** Where the applied policy came from. */
	let source = "default";
	const reader = createRecordReader({
		query,
		read: (rows) => (rows.length === 0 ? { from: "default", policy: {} } : { from: "record", policy: policyOf(rows[0]) }),
		apply: ({ from, policy }) => {
			apply(policy);
			source = from;
		},
		now,
		warn: (line) => warn(`server-policy: ${line}`)
	});
	return Object.freeze({ mark: reader.mark, run: reader.run, state: () => ({ source, ...reader.state() }) });
}

let held = null;

/** Keep the running server's reader for the leaves, or null. */
export function holdPolicyReader(reader) {
	held = reader;
}

/** The running server's reader, or null. */
export const policyReader = () => held;
