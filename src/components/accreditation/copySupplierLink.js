import toast from "react-hot-toast";

import { accreditationLink } from "@/constants/accreditation";

/** Copy a supplier's link to the clipboard and say so. */
export async function copySupplierLink(token) {
  try {
    await navigator.clipboard.writeText(accreditationLink(token));
    toast.success("Supplier link copied");
  } catch {
    toast.error("Could not copy the link");
  }
}
