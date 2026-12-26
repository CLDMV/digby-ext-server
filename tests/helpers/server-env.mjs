/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/server-env.mjs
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
 * @fileoverview The composed server with its store and its record (CLDMV/digby#13, slice S10), and one query through the running
 * engine. The imports of `src/` are made at the call, so a missing file fails the rows that need it and not the whole suite.
 */

import { composeTestHost } from "@cldmv/rummage/testing";
import { UUID } from "@cldmv/rummage/uuid";
import { classifier, container } from "./snapshots.mjs";
import { example } from "./s3-example.mjs";

export const ADMIN = Object.freeze({ sub: "p_ada", email: "ada@example.com", deviceId: "d_ada", isAdmin: true, roles: [] });
export const PERSON = Object.freeze({ sub: "p_bo", email: "bo@example.com", deviceId: "d_bo", isAdmin: false, roles: [] });
/** An administrator's key that may only read. */
export const READER = Object.freeze({ ...ADMIN, readOnly: true });

export const JOB = "digby-ext-server.policy.changed";

const TYPE_A = 1;

/**
 * @param {{ store?: "sqlite"|null }} [options] `store: null` composes no store at all
 * @returns {Promise<object>} the test host
 */
export async function compose({ store = "sqlite" } = {}) {
	// actions want a store to keep their writes in, so the host without one has neither
	const stored = store === null ? { store: null } : { store, packages: ["@cldmv/rummage-ext-store", "@cldmv/rummage-ext-store-driver-sqlite"], actions: { observe: true, transactions: true, effects: true } };
	const t = await composeTestHost({ ext: new URL("../..", import.meta.url), app: "digby", ...stored });
	/** Two turns of the job: one that may be under way, and one that sees every mark. */
	t.tick = async () => {
		// a write's announcement is delivered after its commit
		await t.actions?.idle?.();
		await t.scheduler.run(JOB);
		await t.scheduler.run(JOB);
	};
	t.save = (fields, who = ADMIN, id = UUID.TB().toString()) => t.as(who).invoke("records.apply", { recordType: "server-policy", op: "create", id, fields });
	t.change = (id, fields, who = ADMIN) => t.as(who).invoke("records.apply", { recordType: "server-policy", op: "update", id, fields });
	t.remove = (id, who = ADMIN) => t.as(who).invoke("records.apply", { recordType: "server-policy", op: "delete", id });
	/** The live rows of the record, as stored. */
	t.rows = () =>
		t.storage.raw
			.prepare("SELECT id, data FROM store__records WHERE record_type = 'server-policy' AND deleted_at IS NULL")
			.all()
			.map((row) => ({ id: row.id, data: JSON.parse(row.data) }));
	t.status = () => t.api.server.status();
	return t;
}

/** Both snapshots, pushed the way views and zones push them. */
export async function push(t, zones = [example()]) {
	await t.api.server.snapshot.set("views", classifier());
	await t.api.server.snapshot.zones.set(container({ zones }));
}

/** The engine the server runs, or null. */
export async function engineOf() {
	return (await import("../../src/lib/running.mjs")).running();
}

/** The parts of a wire surface the server looks for, as a plain object a row can take one out of. */
export function surfaceOf(wire, without = {}) {
	const parts = Object.fromEntries(["decode", "encode", "errors", "framer", "tcp", "constants", "record", "domain", "type"].map((name) => [name, wire[name]]));
	return { ...parts, ...without };
}

/**
 * One query over UDP through an engine's channel.
 * @param {object} engine
 * @param {{ name?: string, address?: string }} [args]
 * @returns {Promise<object|null>} the decoded reply, or null when none was sent
 */
export async function ask(engine, { name = "localhost.", address = "10.0.10.50" } = {}) {
	const { wire } = await import("../../src/lib/engine/codec.mjs");
	const sent = [];
	const receive = engine.open({
		listener: "lan",
		transport: "udp",
		send: (bytes) => {
			sent.push(bytes);
			return true;
		}
	});
	const query = wire().encode({ id: 0x1234, flags: { qr: false, opcode: 0, rd: true }, rcode: 0, questions: [{ name, type: TYPE_A, class: 1 }], edns: { udpSize: 4096, version: 0, dnssecOk: false, z: 0, options: [] } });
	await receive(query, { address, port: 40000 }, { address: "10.0.10.11", port: 53 });
	return sent.length === 0 ? null : wire().decode(sent[0]);
}
