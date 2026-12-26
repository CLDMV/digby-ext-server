/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/api/server/lookup.mjs
 *	@Date: 2026-12-25T20:28:45-08:00 (1798259325)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T20:28:45-08:00 (1798259325)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Slothlet leaf, `ext.<app>.server.lookup`, the command `server.lookup` (CLDMV/digby#13, section 12.3): what a device,
 * or a view, would be answered for a name now, and why. It runs the way a packet does and leaves no trace.
 *
 * Signed-in people may run it for what our own zones answer by themselves. Everything else is for administrators, a read-only one
 * included: the TTLs of a kept answer, and with `recurse: false` that there is one, say that somebody looked the name up. The engine
 * decides it (`outside`), before it looks at the memory. Where an answer came from and how long it took are for administrators too.
 */

import { self } from "@cldmv/rummage/runtime";
import { wire } from "../../lib/engine/codec.mjs";
import { givenName } from "../../lib/name.mjs";
import { refusal } from "../../lib/refusal.mjs";
import { ready } from "../../lib/running.mjs";

const KEYS = ["name", "type", "client", "listener", "view", "recurse", "dnssec", "transport"];

/** What each of the plain arguments has to be. An absent one is left to the engine. */
const SHAPES = Object.freeze({
	client: (value) => typeof value === "string",
	listener: (value) => typeof value === "string",
	view: (value) => typeof value === "string",
	recurse: (value) => typeof value === "boolean",
	dnssec: (value) => typeof value === "boolean",
	transport: (value) => value === "udp" || value === "tcp"
});

const bad = (code, message, field) => self.host.errors.answer(code, `server.lookup: ${message}`, { field });

/** The arguments as the engine takes them. */
function given(args) {
	if (args === null || typeof args !== "object" || Array.isArray(args)) throw bad("BAD_REQUEST", "takes { name, type, client or view }", "args");
	const unknown = Object.keys(args).find((key) => !KEYS.includes(key));
	if (unknown !== undefined) throw bad("BAD_REQUEST", `doesn't take ${unknown}`, unknown);
	const wrong = Object.keys(SHAPES).find((key) => args[key] !== undefined && !SHAPES[key](args[key]));
	if (wrong !== undefined) throw bad("BAD_REQUEST", `${wrong} isn't right`, wrong);
	const name = givenName(args.name);
	let type;
	try {
		type = wire().type.parse(args.type);
	} catch {
		throw bad("BAD_TYPE", "type isn't a record type", "type");
	}
	return { ...args, name, type };
}

/** The sentence an administrator gets about the expired answer that was not given. */
function about(cached) {
	if (cached === null || cached === undefined || cached.expired < 0) return "";
	const [size, unit] = [[86_400, "day"], [3600, "hour"], [60, "minute"]].find(([seconds]) => cached.expired >= seconds) ?? [1, "second"];
	const count = Math.floor(cached.expired / size);
	return ` An answer that expired ${count} ${unit}${count === 1 ? "" : "s"} ago is in the cache.`;
}

/** An error of the engine as the caller gets it. Only an administrator's lookup gets as far as `READ_ONLY`, which names what is kept. */
function refused(err) {
	if (err?.code === "READ_ONLY") return self.host.errors.answer("READ_ONLY", `${err.message}${about(err.cached)}`);
	if (err?.code === "BUSY" || err?.code === "PERMISSION_DENIED") return self.host.errors.answer(err.code, err.message);
	return refusal(err);
}

/** The reply in presentation form. */
function shown(reply) {
	const codec = wire();
	const [rcode] = Object.entries(codec.constants.rcode()).find(([, value]) => value === reply.rcode) ?? [`RCODE${reply.rcode}`];
	const lines = (records) => records.map((record) => codec.record.format(record));
	return {
		...reply,
		question: { name: reply.question.name, type: codec.type.mnemonic(reply.question.type) },
		rcode,
		answers: lines(reply.answers),
		authorities: lines(reply.authorities),
		additionals: lines(reply.additionals)
	};
}

/**
 * @param {object} args `{ name, type, client?, listener?, view?, recurse?, dnssec?, transport? }`; `client` or `view` is needed
 * @returns {Promise<object>} section 12.3
 * @throws an answer `BAD_REQUEST`, `BAD_NAME`, `BAD_TYPE`, `UNKNOWN_VIEW`, `NOT_READY`, `PERMISSION_DENIED`, `BUSY` or `READ_ONLY`
 */
export async function lookup(args) {
	const asked = given(args);
	const engine = ready();
	const admin = (await self.host.admin.allowed()) === true;
	const begun = performance.now();
	let reply;
	try {
		reply = await engine.lookup({ ...asked, outside: admin });
	} catch (err) {
		throw refused(err);
	}
	const elapsed = Math.round((performance.now() - begun) * 10) / 10;
	const { source, ...rest } = shown(reply);
	return admin ? { ...rest, source, elapsed } : rest;
}
