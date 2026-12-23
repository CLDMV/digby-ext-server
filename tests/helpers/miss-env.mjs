/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/miss-env.mjs
 *	@Date: 2026-12-23T09:00:00-08:00 (1798045200)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T09:00:00-08:00 (1798045200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The real cache, misses, reply maker and codec with a resolver that is a list of open calls, for the rows of S5 that end calls themselves.
 */

import { cacheKey, createCache } from "../../src/lib/engine/cache.mjs";
import { createMiss } from "../../src/lib/engine/miss.mjs";
import { readPolicy } from "../../src/lib/engine/policy.mjs";
import { createReply } from "../../src/lib/engine/reply.mjs";
import { createClock } from "./clock.mjs";
import { wire } from "./codec.mjs";
import { CLASS, TYPE, a, zeroStats } from "./reply-fixtures.mjs";

export const NAME = "www.example.net.";
export const soa = (ttl = 300, minimum = 300) => ({ name: "example.net.", type: TYPE.SOA, class: CLASS.IN, ttl, data: { mname: "ns1.example.net.", rname: "hostmaster.example.net.", serial: 7, refresh: 3600, retry: 600, expire: 86400, minimum } });
export const good = (address = "10.0.10.7", ttl = 60, name = NAME) => ({ rcode: 0, answers: [a(name, address, ttl)], authorities: [], authenticated: false, next: null });
export const addressOf = (result) => result.entry?.answer?.answers?.[0]?.data?.address ?? null;
export async function settled() {
	for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** The real cache, misses, reply maker and codec. The resolver is a list of open calls that the row ends itself. */
export function make(policy) {
	const stats = zeroStats();
	const clock = createClock();
	const given = readPolicy(policy);
	const reply = createReply({ wire, stats });
	const cache = createCache({ clock, policy: given, reply, format: wire.record.format, stats });
	const calls = [];
	// the resolver stand-in: a list of open calls the row ends itself
	const resolve = (question, options) => new Promise((done, reject) => calls.push({ question, options, done, fail: (code) => reject(Object.assign(new Error(code), { code })) }));
	const miss = createMiss({ stats, clock, timers: clock.timers, policy: given, cache, resolve });
	return { stats, clock, cache, miss, calls, policy: given, zones: {} };
}

export function ask(env, over = {}) {
	const { name = NAME, type = TYPE.A, view = "lan", lan = true, from = "10.0.10.50", internal = false, route = null, dnssec = { wanted: false, unchecked: false }, address = () => null, ...rest } = over;
	return env.miss.fetch({
		key: cacheKey({ view, lan, route: route?.id, dnssec: dnssec.wanted, unchecked: dnssec.unchecked, type, name }),
		question: { name, type, class: CLASS.IN },
		route,
		client: { view, isLan: lan, internal, address: from },
		deadline: env.clock.now() + env.policy.pending.deadline,
		stop: () => false,
		address,
		dnssec,
		strict: 0,
		zones: env.zones,
		...rest
	});
}
/** Ask, and end the call that starts with an answer. */
export async function fill(env, answer = good(), over = {}) {
	const pending = ask(env, over);
	env.calls.at(-1).done(answer);
	return pending;
}
export { CLASS, TYPE, a, cacheKey, readPolicy, wire };
