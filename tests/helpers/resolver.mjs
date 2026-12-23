/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/resolver.mjs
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
 * @fileoverview A stand-in for the resolver (CLDMV/digby#13, sections 3.3 and 3.5). `createResolver()` gives `resolve`
 * and the rules that drive it: `answer`, `fail`, `hold` and `server`. It follows CNAMEs among its own answers, calls `stop`
 * for every target before following it, calls `address(host, from)` for every name server it has a rule for, and writes
 * down every call, every name it would have sent out, and every `stop` and `address` question. It touches no network
 * and remembers nothing it learns from a call, so a test sees only what the engine passed in.
 */

const TYPE_CNAME = 5;
const TYPE_ANY = 255;
const MAX_LINKS = 17;

/** The answer a rule gives when it is only partly written out. */
function complete(answer) {
	return { rcode: 0, answers: [], authorities: [], authenticated: false, next: null, ...answer };
}

/** A rejection with a `code`, as section 3.3 describes. */
function rejection(code, message) {
	return Object.assign(new Error(message ?? code), { code });
}

/**
 * @returns {{
 *   resolve: Function,
 *   answer: (name: string, type: number, answer: object) => void,
 *   fail: (name: string, code: string, message?: string) => void,
 *   hold: (name: string) => { release: (answer?: object) => void, fail: (code: string) => void },
 *   server: (host: string, options?: { name?: string | null, from?: object | null }) => void,
 *   calls: object[], sent: string[], stops: Array<{ name: string, answer: boolean }>, lookups: object[]
 * }}
 */
export function createResolver() {
	const rules = new Map();
	const failures = new Map();
	const holds = new Map();
	const servers = [];
	const calls = [];
	const sent = [];
	const stops = [];
	const lookups = [];

	/** Ask `address` about every name server this call involves. */
	function lookUpServers(question, options) {
		for (const rule of servers) {
			if (rule.name !== null && rule.name !== question.name) continue;
			const from = rule.from === undefined ? options.route : rule.from;
			const answer = options.address(rule.host, from);
			lookups.push({ host: rule.host, from, answer });
			// null means "find it yourself": the resolver would ask public DNS for the host name
			if (answer === null) sent.push(rule.host);
		}
	}

	/** The answer for a question, following CNAMEs among the rules and asking `stop` first. */
	function follow(question, options) {
		const first = rules.get(`${question.name}|${question.type}`);
		if (first === undefined) throw rejection("no-rule", `no rule for ${question.name} type ${question.type}`);
		let out = complete(first);
		out = { ...out, answers: [...out.answers], authorities: [...out.authorities] };
		if (question.type === TYPE_CNAME || question.type === TYPE_ANY) return out;
		const checked = new Set();
		for (let links = 0; links < MAX_LINKS; links++) {
			let last = null;
			for (const record of out.answers) {
				if (record.type !== TYPE_CNAME || checked.has(record)) continue;
				checked.add(record);
				const target = record.data.target.toLowerCase();
				const stopped = options.stop(target);
				stops.push({ name: target, answer: stopped });
				if (stopped) {
					const keep = out.answers.slice(0, out.answers.indexOf(record) + 1);
					return { rcode: 0, answers: keep, authorities: [], authenticated: false, next: target };
				}
				last = target;
			}
			const more = last === null ? undefined : rules.get(`${last}|${question.type}`);
			if (more === undefined) return out;
			sent.push(last);
			const add = complete(more);
			out = {
				rcode: add.rcode,
				answers: [...out.answers, ...add.answers],
				authorities: add.authorities,
				authenticated: out.authenticated && add.authenticated,
				next: add.next
			};
		}
		return out;
	}

	function resolve(question, options) {
		calls.push({ question: { ...question }, options, signal: options.signal, route: options.route, view: options.view, isolated: options.isolated });
		sent.push(question.name);
		lookUpServers(question, options);
		if (holds.has(question.name)) {
			const held = holds.get(question.name);
			return new Promise((done, reject) => {
				held.pending.push({ done, reject, question, options });
				options.signal.addEventListener("abort", () => reject(rejection("aborted")), { once: true });
			});
		}
		if (failures.has(question.name)) {
			const { code, message } = failures.get(question.name);
			return Promise.reject(rejection(code, message));
		}
		try {
			return Promise.resolve(follow(question, options));
		} catch (err) {
			return Promise.reject(err);
		}
	}

	return {
		resolve,
		calls,
		sent,
		stops,
		lookups,

		/** Answer a question for a name and type. */
		answer(name, type, answer) {
			rules.set(`${name}|${type}`, answer);
		},

		/** Reject every call for a name with a code, such as `timeout` or `read-only`. `null` takes the rule away. */
		fail(name, code, message) {
			if (code === null) failures.delete(name);
			else failures.set(name, { code, message });
		},

		/** Keep every call for a name pending until it is released. */
		hold(name) {
			const held = { pending: [] };
			holds.set(name, held);
			return {
				/** Finish the held calls with an answer, or with the rule for the name when none is given. */
				release(answer) {
					holds.delete(name);
					for (const call of held.pending.splice(0)) {
						if (answer !== undefined) call.done(complete(answer));
						else {
							try {
								call.done(follow(call.question, call.options));
							} catch (err) {
								call.reject(err);
							}
						}
					}
				},
				/** Reject the held calls with a code. */
				fail(code) {
					holds.delete(name);
					for (const call of held.pending.splice(0)) call.reject(rejection(code));
				},
				/** How many calls are held now. */
				count: () => held.pending.length
			};
		},

		/** Give the call a name server whose host name `address` is asked about. `from` defaults to the call's own route. */
		server(host, { name = null, from } = {}) {
			servers.push({ host, name, from });
		}
	};
}
