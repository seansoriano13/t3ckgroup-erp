/**
 * Signatures on printouts (#1598, spec #1587 decision 1): the database rules.
 *
 * Anyone who can open a record reads the signature files that record prints,
 * and nothing else in the `signatures` bucket:
 *
 *   Transmittal / TSR  the current signature of a stage signer or a Check by signer
 *                      who did not decline, on a slip the caller reads
 *   Canvass            the current signature of the Canvasser
 *   S0 Evaluation      the signature kept on a sign-off that was not declined
 *   HR forms           the employee's, Head's and HR's kept signatures
 *
 * Cast: `outsider` holds Purchasing access (reads every Transmittal), `dealOwner`
 * is a Canvass member and the S0 Evaluation's creator, `ordinary` reads none of
 * these records, `head` is the Head of the HR forms, `ordinary` their employee.
 * `ipasSigner`, `checkByTwo`, `support`, `finance` and `hr` are the signers.
 *
 * Records are seeded on the superuser connection with triggers off (as the
 * other fixtures' teardown does), so the subject is who may read the file.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"

const svc = () => serviceClient()

const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
)
const uploaded = []
const upload = (employeeKey) => uploadFor(ids[employeeKey])
async function uploadFor(employeeId) {
    const path = `${employeeId}/${crypto.randomUUID()}.png`
    const { error } = await svc().storage.from("signatures").upload(path, PNG, { contentType: "image/png", upsert: false })
    if (error) throw new Error(`Uploading ${path}: ${error.message}`)
    uploaded.push(path)
    return path
}
const setSignaturePath = async (key, path) => {
    const { error } = await svc().from("employees").update({ signature_path: path }).eq("id", ids[key])
    if (error) throw error
}
const canDownload = async (who, path) => {
    const { data, error } = await (await clientFor(who)).storage.from("signatures").download(path)
    return !error && Boolean(data)
}
const readsAll = async (who, paths) => (await Promise.all(paths.map((p) => canDownload(who, p)))).every(Boolean)

/** Runs `work` on the superuser connection with triggers and foreign keys off for the transaction. */
async function seed(work) {
    const client = await sql().connect()
    try {
        await client.query("begin")
        await client.query("set local session_replication_role = replica")
        await work(client)
        await client.query("commit")
    } catch (error) {
        await client.query("rollback").catch(() => {})
        throw error
    } finally {
        client.release()
    }
}

/**
 * A person no other test uses. The cast sign slips across the suite, and a signature confirmed on any readable slip
 * rightly opens, so "this one stays closed" needs a signer with no other records.
 */
async function signerWithNoOtherRecords(label) {
    const id = crypto.randomUUID()
    made.people.push(id)
    const path = await uploadFor(id)
    await seed((c) =>
        c.query(
            `insert into public.employees (id, email, name, department, role, employment_status, signature_path)
             values ($1, $2, $3, 'SALES', 'SALES EXECUTIVE', 'Regular', $4)`,
            [id, `p1598-${label}-${tag}@policy-tier.invalid`, `P1598 ${label}`, path],
        ),
    )
    return { id, path }
}

const made = { people: [], slips: [], requests: [], matrices: [], forms: [] }
const FORM_TABLES = ["sil_leaves", "offset_leaves", "lwop_leaves", "overtime_requests", "undertime_requests"]
const tag = crypto.randomUUID().slice(0, 8)

beforeAll(async () => {
    await ensureCastLoaded()
    const flag = await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider)
    if (flag.error) throw flag.error
})

afterAll(async () => {
    await seed(async (c) => {
        await c.query("delete from public.transmittal_stages where transmittal_id = any($1::uuid[])", [made.slips])
        await c.query("delete from public.transmittals where id = any($1::uuid[])", [made.slips])
        await c.query("delete from public.request_canvasses where request_id = any($1::uuid[])", [made.requests])
        await c.query("delete from public.purchase_request_members where request_id = any($1::uuid[])", [made.requests])
        await c.query("delete from public.purchase_requests where id = any($1::uuid[])", [made.requests])
        await c.query("delete from public.costing_signoffs where matrix_id = any($1::uuid[])", [made.matrices])
        await c.query("delete from public.costing_matrices where id = any($1::uuid[])", [made.matrices])
        await c.query("delete from public.employees where id = any($1::uuid[])", [made.people])
        for (const table of FORM_TABLES) {
            await c.query(`delete from public.${table} where id = any($1::uuid[])`, [made.forms])
        }
    })
    await svc().from("employees").update({ has_purchasing_flow: false, signature_path: null }).in("id", Object.values(ids))
    if (uploaded.length) await svc().storage.from("signatures").remove(uploaded)
})

describe("Transmittal and TSR signatures", () => {
    it("opens a stage signer's and a Check by signer's current file to a reader of the slip, and no other file", async () => {
        const stageFirst = await upload("ipasSigner")
        const stageSecond = await upload("checkByTwo") // the TSR's Checked by
        const checkBy = await upload("support")
        const oldVersion = await upload("ipasSigner")
        const declined = await signerWithNoOtherRecords("declined")
        const unconfirmed = await signerWithNoOtherRecords("unconfirmed")
        await setSignaturePath("ipasSigner", stageFirst)
        await setSignaturePath("checkByTwo", stageSecond)
        await setSignaturePath("support", checkBy)

        const slip = crypto.randomUUID()
        made.slips.push(slip)
        await seed(async (c) => {
            await c.query(
                `insert into public.transmittals (id, number, origin, priority, entity, prepared_by, state, check_warehouse, submitted_at,
                        check_by_first_id, check_by_first_at, check_by_second_id, check_by_second_at,
                        check_by_second_signature_declined)
                 values ($1, $2, 'purchasing', 'low', 'T3ck', $3, 'awaiting_check', true, now(), $4, now(), $5, now(), true)`,
                [slip, `TG03-P1598-${tag}`, ids.warehouse, ids.support, declined.id],
            )
            // A stage whose signer has not confirmed their stored signature prints the name only.
            await c.query(
                `insert into public.transmittal_stages (transmittal_id, stage, first_signer_id, first_signed_at, first_confirmed)
                 values ($1, 'warehouse_checking', $2, now(), false)`,
                [slip, unconfirmed.id],
            )
            await c.query(
                `insert into public.transmittal_stages (transmittal_id, stage, first_signer_id, first_signed_at,
                        first_confirmed, second_signer_id, second_signed_at, second_confirmed)
                 values ($1, 'technical_inspection', $2, now(), true, $3, now(), true)`,
                [slip, ids.ipasSigner, ids.checkByTwo],
            )
        })

        expect(await readsAll("outsider", [stageFirst, stageSecond, checkBy]), "a Purchasing reader").toBe(true)
        expect(await canDownload("outsider", oldVersion), "an older version nobody printed").toBe(false)
        expect(await canDownload("outsider", declined.path), "a declined Check by signature").toBe(false)
        expect(await canDownload("outsider", unconfirmed.path), "an unconfirmed stage signature").toBe(false)
        for (const who of ["ordinary", "dealOwner", "head"]) {
            expect(await canDownload(who, stageFirst), `${who} cannot open the slip`).toBe(false)
            expect(await canDownload(who, checkBy), `${who} cannot open the slip`).toBe(false)
        }

        // A signer who changes their file later: the old file is no longer printed, so it closes.
        const later = await upload("ipasSigner")
        await setSignaturePath("ipasSigner", later)
        expect(await canDownload("outsider", stageFirst)).toBe(false)
        expect(await canDownload("outsider", later)).toBe(true)
    })
})

describe("Canvass signatures", () => {
    it("opens the Canvasser's current file to a reader of the Canvass, and no one else", async () => {
        const canvasser = await upload("support")
        await setSignaturePath("support", canvasser)
        const request = crypto.randomUUID()
        made.requests.push(request)
        await seed(async (c) => {
            await c.query(`insert into public.purchase_requests (id, title, created_by) values ($1, $2, $3)`, [request, `1598 ${tag}`, ids.dealOwner])
            await c.query(`insert into public.purchase_request_members (request_id, employee_id, side) values ($1, $2, 'sales')`, [request, ids.dealOwner])
            await c.query(`insert into public.request_canvasses (request_id, number, canvasser_id) values ($1, $2, $3)`, [request, `CV-1598-${tag}`, ids.support])
        })

        expect(await canDownload("dealOwner", canvasser), "a member of the request").toBe(true)
        for (const who of ["ordinary", "head", "stageParticipant"]) {
            expect(await canDownload(who, canvasser), `${who} cannot open the Canvass`).toBe(false)
        }
    })
})

describe("S0 Evaluation signatures", () => {
    it("opens a kept signature on a sign-off to a reader, never a declined one or a signer's other file", async () => {
        const kept = await upload("ipasSigner")
        const declinedFile = await upload("finance")
        const other = await upload("ipasSigner")
        const clearedFile = await upload("support")
        await setSignaturePath("ipasSigner", other)
        const matrix = crypto.randomUUID()
        made.matrices.push(matrix)
        await seed(async (c) => {
            await c.query(`insert into public.costing_matrices (id, s0_number, created_by) values ($1, $2, $3)`, [matrix, `S0-1598-${tag}`, ids.dealOwner])
            await c.query(
                `insert into public.costing_signoffs (matrix_id, role, signed_by, signature_declined, signature_version)
                 values ($1, 'evaluation_approved', $2, false, $3), ($1, 'costed', $4, true, $5)`,
                [matrix, ids.ipasSigner, kept, ids.finance, declinedFile],
            )
            // A sign-off that was undone no longer prints, so its file stays closed.
            await c.query(
                `insert into public.costing_signoffs (matrix_id, role, signed_by, signature_declined, signature_version, cleared_at, cleared_reason)
                 values ($1, 'prepared', $2, false, $3, now(), 'redo')`,
                [matrix, ids.support, clearedFile],
            )
        })

        expect(await canDownload("dealOwner", kept), "the creator reads the evaluation").toBe(true)
        expect(await canDownload("dealOwner", declinedFile), "a declined sign-off prints the name only").toBe(false)
        expect(await canDownload("dealOwner", clearedFile), "a cleared sign-off").toBe(false)
        expect(await canDownload("dealOwner", other), "the signer's other file").toBe(false)
        expect(await canDownload("ordinary", kept), "someone who cannot open it").toBe(false)
    })
})

describe("HR form signatures", () => {
    it.each(FORM_TABLES)("%s: the employee reads the Head's and HR's files, the Head reads the employee's and HR's, others read none", async (table) => {
        const employeeFile = await upload("ordinary")
        const headFile = await upload("head")
        const hrFile = await upload("hr")
        const headOther = await upload("head")
        await setSignaturePath("head", headOther)
        const form = crypto.randomUUID()
        made.forms.push(form)
        await seed(async (c) => {
            await c.query(
                `insert into public.${table} (id, employee_id, date, hours, head_id, employee_signature_version, head_signature_version, hr_signature_version, hr_processed_by${table === "sil_leaves" || table === "lwop_leaves" ? ", reason" : ""})
                 values ($1, $2, current_date, 1, $3, $4, $5, $6, $7${table === "sil_leaves" || table === "lwop_leaves" ? ", 'test'" : ""})`,
                [form, ids.ordinary, ids.head, employeeFile, headFile, hrFile, ids.hr],
            )
        })

        expect(await readsAll("ordinary", [headFile, hrFile]), "the employee").toBe(true)
        expect(await readsAll("head", [employeeFile, hrFile]), "the Head").toBe(true)
        for (const who of ["dealOwner", "support", "outsider"]) {
            expect(await canDownload(who, headFile), `${who} cannot open the form`).toBe(false)
            expect(await canDownload(who, hrFile), `${who} cannot open the form`).toBe(false)
        }
        expect(await canDownload("ordinary", headOther), "the Head's other file").toBe(false)
    })
})

describe("paths a client can write", () => {
    // The request guard lets a filer change only the status, and clears the Head's and HR's
    // columns on insert, so the guard under test is reached by the employee's own insert and by
    // HR (who may write any column of another person's form).
    const pendingForm = async () => {
        const form = crypto.randomUUID()
        made.forms.push(form)
        await seed(async (c) => {
            await c.query(
                `insert into public.overtime_requests (id, employee_id, date, hours, status, head_id) values ($1, $2, current_date, 1, 'PENDING', $3)`,
                [form, ids.ordinary, ids.dealOwner],
            )
        })
        return form
    }
    const asHr = async (patch, form) => (await clientFor("hr")).from("overtime_requests").update(patch).eq("id", form).select()

    it("refuses a forged path on the employee's own new form", async () => {
        const victim = await upload("support")
        const form = crypto.randomUUID()
        made.forms.push(form)
        const { error } = await (await clientFor("ordinary"))
            .from("overtime_requests")
            .insert({ id: form, employee_id: ids.ordinary, date: new Date().toISOString().slice(0, 10), hours: 1, head_id: ids.head, employee_signature_version: victim })
        expect(error?.code).toBe("42501")
    })

    it("refuses a forged path written by HR, in any of the three columns", async () => {
        const victim = await upload("support")
        for (const column of ["employee_signature_version", "head_signature_version", "hr_signature_version"]) {
            const form = await pendingForm()
            const { error } = await asHr({ [column]: victim }, form)
            expect(error?.code, column).toBe("42501")
        }
    })

    it("still lets HR keep their own file, or none", async () => {
        const mine = await upload("hr")
        const form = await pendingForm()
        const { data, error } = await asHr({ hr_signature_version: mine }, form)
        expect(error).toBeNull()
        expect(data).toHaveLength(1)
        const second = await pendingForm()
        expect((await asHr({ hr_signature_version: null }, second)).error).toBeNull()
    })

    it("does not open a file on a form whose path sits in someone else's folder", async () => {
        const victim = await upload("support")
        const form = crypto.randomUUID()
        made.forms.push(form)
        // Written with the service role, as a forged value that got past the guard would be.
        await seed(async (c) => {
            await c.query(
                `insert into public.overtime_requests (id, employee_id, date, hours, head_id, employee_signature_version, head_signature_version, hr_signature_version, hr_processed_by)
                 values ($1, $2, current_date, 1, $3, $4, $4, $4, $3)`,
                [form, ids.ordinary, ids.dealOwner, victim],
            )
        })
        expect(await canDownload("ordinary", victim)).toBe(false)
        expect(await canDownload("dealOwner", victim)).toBe(false)
    })

    it("refuses saving a signature path in another employee's folder, and does not open it through a signed slip", async () => {
        const victim = await upload("support")
        const { error } = await (await clientFor("ordinary")).from("employees").update({ signature_path: victim }).eq("id", ids.ordinary)
        expect(error?.code).toBe("42501")

        // Even if such a path got stored (service role), the signer's own folder must match.
        await setSignaturePath("ordinary", victim)
        const slip = crypto.randomUUID()
        made.slips.push(slip)
        await seed(async (c) => {
            await c.query(
                `insert into public.transmittals (id, number, origin, priority, entity, prepared_by, state, check_warehouse, submitted_at)
                 values ($1, $2, 'purchasing', 'low', 'T3ck', $3, 'warehouse_checking', true, now())`,
                [slip, `TG03-F1598-${tag}`, ids.warehouse],
            )
            await c.query(
                `insert into public.transmittal_stages (transmittal_id, stage, first_signer_id, first_signed_at, first_confirmed)
                 values ($1, 'warehouse_checking', $2, now(), true)`,
                [slip, ids.ordinary],
            )
        })
        expect(await canDownload("outsider", victim)).toBe(false)
        await setSignaturePath("ordinary", null)

        const own = await upload("ordinary")
        expect((await (await clientFor("ordinary")).from("employees").update({ signature_path: own }).eq("id", ids.ordinary)).error).toBeNull()
    })
})

describe("what stays as it was", () => {
    it("keeps the own-file rule, and refuses a file nobody printed", async () => {
        const mine = await upload("ordinary")
        const stray = await upload("support")
        expect(await canDownload("ordinary", mine)).toBe(true)
        expect(await canDownload("hr", mine)).toBe(true)
        expect(await canDownload("outsider", stray)).toBe(false)
        expect(await canDownload("dealOwner", stray)).toBe(false)
    })
})
