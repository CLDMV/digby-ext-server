/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/certificate.mjs
 *	@Date: 2026-12-25T16:33:22-08:00 (1798245202)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T16:33:22-08:00 (1798245202)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Is the certificate of encrypted DNS good for devices, and if not, what is wrong (CLDMV/digby#115, slice E2). The page,
 * health, automatic discovery and the profile file ask `certificateState`; none of them judges by itself. Pure: it is given the
 * time and everything it looks at, keeps nothing and changes nothing.
 *
 * `good` says that nothing is wrong that can be seen from here. Whether a device trusts the issuer, and whether the chain is complete,
 * is not among what rummage tells.
 *
 * A certificate that is wrong but that rummage can serve stays in service and is reported: a device that doesn't check it still gets
 * encryption.
 */

/** A certificate "runs out soon" when less than this is left, or less than a third of its lifetime if that is shorter. */
const SOON = 14 * 24 * 60 * 60 * 1000;
/** What goes into `values`: health throws away a whole finding with a list over 50 entries or a text over 500 characters. */
const NAMES = 10;
const NAME = 253;
const WHY = 200;
/** The reasons of a listener row whose certificate files can't be used. */
const FILES = Object.freeze(["missing", "unreadable", "mismatch"]);

const state = (name, weight, when) => Object.freeze({ name, weight, when });

/** Every state, the first that fits counts. A weight of null is no finding. */
const STATES = Object.freeze([
	state("off", null, (f) => !f.on),
	state("unnamed", null, (f) => !f.name),
	state("unset", "outage", (f) => f.refusal?.code === "net-certificate"),
	...FILES.map((reason) => state(reason, "outage", (f) => f.faults.has(reason))),
	state("unknown", null, (f) => f.refusal !== null || !f.told),
	state("self", "outage", (f) => f.certificate.selfSigned),
	state("early", "outage", (f) => f.now < f.from),
	state("expired", "outage", (f) => f.now > f.to),
	state("name", "outage", (f) => f.certificate.covers === false),
	state("address", "outage", (f) => f.address === false),
	state("refused", "risk", (f) => Boolean(f.certificate.refused)),
	state("soon", "risk", (f) => f.to - f.now < Math.min(SOON, (f.to - f.from) / 3)),
	state("good", null, () => true)
]);

const isText = (value) => typeof value === "string" && value !== "";
/** A date without its zone would be read in this machine's own, and be wrong by hours. */
const ZONE = /(?:Z|GMT|[+-]\d{2}:?\d{2})$/;
/** The time of a date as rummage gives it, NaN when it can't be read. */
const time = (value) => (typeof value === "string" && ZONE.test(value) ? Date.parse(value) : Number.NaN);
const day = (at) => new Date(at).toISOString().slice(0, 10);

/** What the texts name. What isn't known is left out, and no other field of the certificate gets in. */
function valuesOf(name, certificate, from, to) {
	const values = {};
	if (isText(name)) values.name = name.slice(0, NAME);
	if (Array.isArray(certificate?.names)) {
		const names = certificate.names.filter(isText).slice(0, NAMES).map((one) => one.slice(0, NAME));
		values.names = Object.freeze(names);
		values.more = certificate.names.length - names.length;
	}
	if (Number.isFinite(from)) values.from = day(from);
	if (Number.isFinite(to)) values.until = day(to);
	const why = [certificate?.refused?.reason, certificate?.refused?.code].find(isText);
	if (why !== undefined) values.why = why.slice(0, WHY);
	return Object.freeze(values);
}

/**
 * @param {object} input
 * @param {boolean} input.on - whether encrypted DNS is switched on
 * @param {string|null} [input.name] - the name for devices
 * @param {{ code: string, reason?: string }|null} [input.refusal] - what `listen("dot")` rejected with
 * @param {Array<{ address: string, port: number, state: string, code: string|null, reason: string|null }>} [input.rows] - the listener's rows
 * @param {{ names: string[], valid: { from: string, to: string }, selfSigned: boolean, covers: boolean, refused: object|null }|null} [input.certificate] -
 *   what `dot.certificate({ name })` gave for this same `name`; `covers` says whether it is for the name, so no name is compared here
 * @param {boolean|null} [input.address] - whether Digby has an address record for the name, null when nobody has looked
 * @param {number} input.now - the corrected time in milliseconds
 * @returns {Readonly<{ state: string, open: boolean, weight: "outage"|"risk"|null, values: object }>} `open` is what the rows
 *   say, never a conclusion from the state
 */
export function certificateState({ on, name = null, refusal = null, rows = [], certificate = null, address = null, now }) {
	const open = rows.some((row) => row.state === "listening");
	// a row speaks about the certificate only while no row listens
	const reasons = (open ? [] : rows.filter((row) => row.code === "net-certificate")).map((row) => row.reason);
	const faults = new Set(reasons.map((reason) => (FILES.includes(reason) ? reason : "unreadable")));
	const from = time(certificate?.valid?.from);
	const to = time(certificate?.valid?.to);
	// whether everything that is judged below can be told
	const told =
		Array.isArray(certificate?.names) &&
		certificate.names.every((one) => typeof one === "string") &&
		typeof certificate.selfSigned === "boolean" &&
		typeof certificate.covers === "boolean" &&
		Number.isFinite(from) &&
		Number.isFinite(to) &&
		Number.isFinite(now);
	const facts = { on, name, refusal, faults, told, certificate, address, now, from, to };
	const found = STATES.find((entry) => entry.when(facts));
	return Object.freeze({ state: found.name, open, weight: found.weight, values: valuesOf(name, certificate, from, to) });
}
