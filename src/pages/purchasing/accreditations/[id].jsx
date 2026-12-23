import { useParams, useNavigate } from "react-router";

import ProtectedRoute from "@/components/ProtectedRoute";
import AccreditationRecord from "@/components/accreditation/AccreditationRecord";
import AccreditationsPage from "./index";

// The record is a window over the list, and the URL stays a deep link.
export default function AccreditationRoute() {
  const { id } = useParams();
  const navigate = useNavigate();
  return (
    <>
      <AccreditationsPage />
      <ProtectedRoute>
        <AccreditationRecord key={id} id={id} onClose={() => navigate("/purchasing/accreditations")} />
      </ProtectedRoute>
    </>
  );
}
