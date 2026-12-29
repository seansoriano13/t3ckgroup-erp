/**
 * "Make a task" on a chat message and "Became a task" under it (#1959), driven through a record chat
 * (the Transmittal's). What the person may read is the database's answer, stubbed here.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import { renderWithProviders, setupUser } from "@/test/support"
import { db } from "@/test/db/store"
import { makeEmployee } from "@/test/factories"
import { stubRpc } from "@/test/msw/server"
import TransmittalChat from "@/components/transmittals/TransmittalChat"
import { splitReferences, taskDescriptionOf } from "@/services/messageTaskService"
import { CameFromChat } from "@/components/chat/MessageTasks"

let authUser
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: authUser }) }))

const OPEN_TASK = "11111111-1111-4111-8111-111111111111"
const SHUT_TASK = "22222222-2222-4222-8222-222222222222"

let slipId, messageId, calls

beforeEach(() => {
  const me = makeEmployee({ name: "Ben Cruz", accessRights: { purchasing: "full" } })
  slipId = db.seed("transmittals", {
    number: "TG03-1",
    origin: "purchasing",
    priority: "high",
    entity: "T3ck Trading",
    prepared_by: me.id,
    state: "draft",
  }).id
  authUser = { id: me.id, name: "Ben Cruz" }
  messageId = db.seed("transmittal_messages", {
    id: crypto.randomUUID(),
    transmittal_id: slipId,
    author_id: me.id,
    content: "Please count the harnesses",
    metadata: { attachments: [{ url: "https://files.test/count.pdf", name: "count.pdf" }] },
    created_at: "2026-11-01T00:00:00Z",
  }).id
  calls = []
  stubRpc("transmittal_chat_people", () => [])
  stubRpc("chat_message_tasks", (args) => {
    calls.push(args)
    return [
      { message_id: messageId, kind: "TASK", record_id: OPEN_TASK, state: "open", title: "Count harnesses", status: "INCOMPLETE" },
      { message_id: messageId, kind: "GROUP_TASK", record_id: SHUT_TASK, state: "no_access", title: null, status: null },
    ]
  })
})

const openChat = () =>
  renderWithProviders(
    <MemoryRouter>
      <TransmittalChat transmittalId={slipId} />
    </MemoryRouter>,
  )

describe("a message that became tasks", () => {
  it("lists them all from one call, and names no task the reader cannot open", async () => {
    openChat()

    const lines = await screen.findAllByTestId("became-task")
    expect(lines).toHaveLength(2)
    expect(within(lines[0]).getByRole("button", { name: "Count harnesses" })).toBeInTheDocument()
    expect(lines[1]).toHaveTextContent("Became a Group Task· you can't open it")
    expect(calls).toEqual([{ p_chat_kind: "TRANSMITTAL", p_message_ids: [messageId] }])
  })
})

describe("Make a task", () => {
  it("opens Log Task with the text, offers the files unticked and saves nothing", { timeout: 60000 }, async () => {
    const user = setupUser()
    openChat()

    await user.click(await screen.findByRole("button", { name: "Make a task" }))

    const offered = await screen.findByRole("region", { name: "From the chat message" }, { timeout: 20000 })
    expect(within(offered).getByRole("checkbox", { name: "count.pdf" })).not.toBeChecked()
    expect(screen.getByDisplayValue("Please count the harnesses")).toBeInTheDocument()
    expect(screen.queryByText("Create more")).not.toBeInTheDocument()
    expect(db.rows("tasks")).toHaveLength(0)
    // Only someone who may manage Group Tasks is offered one.
    expect(screen.queryByRole("button", { name: "Make a Group Task" })).not.toBeInTheDocument()
  })
})

describe("what the new task starts with", () => {
  const references = [
    { kind: "SOR", id: OPEN_TASK },
    { kind: "MEMO", id: SHUT_TASK },
  ]

  it("keeps the kinds a Group Task holds as References and the rest as links", () => {
    expect(splitReferences(references, "GROUP_TASK")).toEqual({ held: [references[0]], linked: [references[1]] })
    expect(splitReferences(references, "TASK")).toEqual({ held: [], linked: references })
  })

  it("writes a link by kind only, never a record's number or title", () => {
    expect(taskDescriptionOf("Sign this", [references[1]])).toBe(
      `Sign this\n\nMemo: ${window.location.origin}/memos?record=${SHUT_TASK}`,
    )
  })
})

describe("in the task's window", () => {
  const show = () =>
    renderWithProviders(
      <MemoryRouter>
        <CameFromChat taskKind="TASK" taskId={OPEN_TASK} fromChatKind="TEAM" />
      </MemoryRouter>,
    )

  it("offers the chat only when the database names it", async () => {
    stubRpc("task_chat_source", () => [{ chat_kind: "TEAM", chat_id: SHUT_TASK }])
    show()
    expect(await screen.findByRole("button", { name: "Open the chat" })).toBeInTheDocument()
  })

  it("otherwise says only that it came from a chat", async () => {
    let asked = false
    stubRpc("task_chat_source", () => {
      asked = true
      return [{ chat_kind: "TEAM", chat_id: null }]
    })
    show()
    await vi.waitFor(() => expect(asked).toBe(true))
    expect(screen.getByText("Made from a chat message.")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Open the chat" })).not.toBeInTheDocument()
  })
})
