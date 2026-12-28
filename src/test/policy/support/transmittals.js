/**
 * Cleaning up Transmittal fixtures (#252 to #257).
 *
 * A Transmittal is never deleted by the front door: triggers
 * refuse it, and the stages and lines hang off it. Teardown removes
 * what the fixture's employees raised by the one route that switches the
 * triggers off, the superuser connection this tier already uses for seeding,
 * as support/ipas.js does. Children go first, by hand, because the cascade is
 * off too. Teardown runs this before the IPAS and the employees go.
 */
import { sql } from "./stack.js"

/** Every table holding a Transmittal's rows is keyed by `transmittal_id`; they go before the slips. */
async function transmittalChildTables(client) {
    const { rows } = await client.query(
        `select table_name from information_schema.columns
          where table_schema = 'public' and column_name = 'transmittal_id' and table_name <> 'transmittals'`,
    )
    return rows.map((r) => r.table_name)
}

/** Removes the Transmittals the fixture's employees made, with everything under them. */
export async function purgeFixtureTransmittals(emailLike) {
    const client = await sql().connect()
    try {
        await client.query("begin")
        await client.query("set local session_replication_role = replica")

        const { rows: slips } = await client.query(
            `select id from public.transmittals
              where prepared_by in (select id from public.employees where email like $1)`,
            [emailLike],
        )
        const slipIds = slips.map((r) => r.id)
        for (const table of await transmittalChildTables(client)) {
            await client.query(`delete from public.${table} where transmittal_id = any($1::uuid[])`, [slipIds])
        }
        await client.query(`delete from public.transmittals where id = any($1::uuid[])`, [slipIds])

        // Repair list items added by hand hang off no slip (#2011).
        const fixtureIds = `(select id from public.employees where email like $1)`
        await client.query(`delete from public.repair_events where actor_id in ${fixtureIds}`, [emailLike])
        await client.query(`delete from public.repair_photos where uploaded_by in ${fixtureIds}`, [emailLike])
        await client.query(`delete from public.repairs where added_by in ${fixtureIds} or holder_id in ${fixtureIds}`, [emailLike])

        // The event trails the fixture's employees acted in, and evidence they uploaded.
        await client.query(
            `delete from public.pms_handoff_events where actor_id in (select id from public.employees where email like $1)`,
            [emailLike],
        )
        await client.query(
            `delete from public.pms_evidence where uploaded_by in (select id from public.employees where email like $1)`,
            [emailLike],
        )

        // Staff list memberships the tier seeded; the signer-list log keeps its own history.
        await client.query(
            `delete from public.ipas_signer_lists
              where employee_id in (select id from public.employees where email like $1)`,
            [emailLike],
        )

        await client.query("commit")
    } catch (error) {
        await client.query("rollback").catch(() => {})
        throw error
    } finally {
        client.release()
    }
}
