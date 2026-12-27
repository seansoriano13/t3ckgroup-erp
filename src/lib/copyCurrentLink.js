import toast from "react-hot-toast";

// Copies the address of the open window (window.location.href). A window that
// has an address (spec #1013) is shared by pasting it, so this is the one
// "Copy link" every record header uses.
export const copyCurrentLink = () => copyLink(window.location.href);

export async function copyLink(href) {
  try {
    await navigator.clipboard.writeText(href);
    toast.success("Link copied");
  } catch {
    toast.error("Could not copy the link");
  }
}
