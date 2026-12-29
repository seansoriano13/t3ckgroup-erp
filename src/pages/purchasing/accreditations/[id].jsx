import { useParams } from "react-router";

import ProtectedRoute from "@/components/ProtectedRoute";
import AccreditationRecord from "@/components/accreditation/AccreditationRecord";
import AccreditationsPage from "./index";
import { useRecordClose } from "@/hooks/useRecordTrail";

// The record is a window over the list, and the URL stays a deep link.
export default function AccreditationRoute() {
  const { id } = useParams();
  const close = useRecordClose("/purchasing/accreditations");
  return (
    <>
      <AccreditationsPage />
      <ProtectedRoute>
        <AccreditationRecord key={id} id={id} onClose={close} />
      </ProtectedRoute>
    </>
  );
}
