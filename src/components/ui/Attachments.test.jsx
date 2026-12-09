import { describe, expect, it } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { storageObjects, resetStorageStubs } from "@/test/msw/storage"
import { AttachmentList } from "./Attachments"
import { AttachmentEvidence } from "./AttachmentEvidence"
import Avatar from "../Avatar"

/**
 * Small boxes show a small Cloudinary copy; opening the file still fetches
 * the original. See lib/cloudinaryThumb.
 */
const photo = "https://res.cloudinary.com/c/image/upload/v1/task-attachments/photo.jpg"

describe("Cloudinary thumbnails", () => {
  it("an attachment list shows a resized preview but links to the original", () => {
    render(<AttachmentList attachments={[{ url: photo, name: "photo.jpg", type: "image/jpeg" }]} />)

    const img = screen.getByAltText("photo.jpg")
    expect(img).toHaveAttribute("src", "https://res.cloudinary.com/c/image/upload/c_limit,w_320,q_auto,f_auto/v1/task-attachments/photo.jpg")
    expect(img.closest("a")).toHaveAttribute("href", photo)
  })

  it("procurement reference photos use a small square thumbnail", () => {
    render(<AttachmentEvidence attachments={[{ url: photo, name: "ref.jpg", type: "image/jpeg" }]} />)

    expect(screen.getByAltText("ref.jpg")).toHaveAttribute(
      "src",
      "https://res.cloudinary.com/c/image/upload/c_fill,w_96,h_96,q_auto,f_auto/v1/task-attachments/photo.jpg",
    )
  })

  it("an avatar asks for a 96px square instead of the full upload", () => {
    render(<Avatar name="Ana Reyes" src={photo} />)

    expect(screen.getByAltText("Ana Reyes")).toHaveAttribute(
      "src",
      "https://res.cloudinary.com/c/image/upload/c_fill,w_96,h_96,q_auto,f_auto/v1/task-attachments/photo.jpg",
    )
  })

  it("an avatar from anywhere else is left alone", () => {
    const google = "https://lh3.googleusercontent.com/a/abc=s96-c"
    render(<Avatar name="Ana Reyes" src={google} />)

    expect(screen.getByAltText("Ana Reyes")).toHaveAttribute("src", google)
  })
})

describe("private attachments (#1620)", () => {
  it("opens a private file through a freshly signed link, and a public one as before", async () => {
    resetStorageStubs()
    storageObjects.set("hr-attachments/emp-1/u-med.pdf", { bytes: new ArrayBuffer(4), contentType: "application/pdf" })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={client}>
        <AttachmentList
          compact
          attachments={[
            { path: "emp-1/u-med.pdf", bucket: "hr-attachments", name: "med.pdf", type: "application/pdf" },
            { url: "https://example.test/public.pdf", name: "public.pdf" },
          ]}
        />
      </QueryClientProvider>,
    )

    await waitFor(() => expect(screen.getByTitle("med.pdf").closest("a")).not.toBeNull())
    expect(screen.getByTitle("med.pdf").closest("a").getAttribute("href")).toContain("/object/sign/hr-attachments/emp-1/u-med.pdf?token=")
    expect(screen.getByTitle("public.pdf").closest("a")).toHaveAttribute("href", "https://example.test/public.pdf")
  })
})
