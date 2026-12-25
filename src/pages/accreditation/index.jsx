import { useLocation } from "react-router";
import SupplierApplication from "@/components/accreditation/SupplierApplication";

// Public: no login. The token sits in the fragment (/accreditation#<token>), so it reaches no
// server log or error tracker.
export default function AccreditationPage() {
  const { hash } = useLocation();
  const token = hash.slice(1);
  return <SupplierApplication key={token} token={token} />;
}
