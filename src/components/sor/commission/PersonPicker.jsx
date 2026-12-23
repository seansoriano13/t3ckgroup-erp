import { useNavigate } from "react-router";
import PeoplePicker from "../../ui/PeoplePicker";
import { SELECTOR_TYPES } from "../../../utils/resolvePeople";

/** Opens anyone's commission page; shown to the full view only (the database refuses anyone else). */
export default function PersonPicker() {
  const navigate = useNavigate();
  return (
    <PeoplePicker
      single
      types={[SELECTOR_TYPES.EMPLOYEE]}
      value={[]}
      onChange={([picked]) => picked && navigate(`/sors/commission/${picked.id}`)}
      placeholder="Open a person"
    />
  );
}
