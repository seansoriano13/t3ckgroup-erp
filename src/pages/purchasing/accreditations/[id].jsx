import { useLocation, useParams } from "react-router";

import ProtectedRoute from "@/components/ProtectedRoute";
import AccreditationRecord from "@/components/accreditation/AccreditationRecord";
import AccreditationsPage from "./index";
import { useRecordClose } from "@/hooks/useRecordTrail";

// The record is a window over the list, and the URL stays a deep link.
export default function AccreditationRoute() {
  const { id } = useParams();
  // Opened from an IPAS badge: Close goes back there.
  const returnTo = useLocation().state?.returnTo?.path;
  const close = useRecordClose(returnTo || "/purchasing/accreditations");
  return (
    <>
      <AccreditationsPage />
      <ProtectedRoute>
        <AccreditationRecord key={id} id={id} onClose={close} />
      </ProtectedRoute>
    </>
  );
}
