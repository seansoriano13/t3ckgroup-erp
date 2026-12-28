import { useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import toast from "react-hot-toast";
import { FileInput } from "@/components/ui/FileInput";
import { facilitiesService } from "@/services/facilitiesService";
import { floorLabel } from "@/utils/facilityStatus";
import { parseOfficeMapFile, planTies, roomsWithoutArea } from "@/utils/officeMap";
import SettingsCard from "./SettingsCard";

/** Saves every floor of the file, then ties areas to rooms of the same name. */
async function save(file) {
  const maps = parseOfficeMapFile(await file.text());
  for (const { floor, layout } of maps) await facilitiesService.saveMap(floor, layout);
  const [areas, stored] = await Promise.all([facilitiesService.listAreas(), facilitiesService.listMaps()]);
  for (const { area, floor, map_room } of planTies(areas, stored)) await facilitiesService.saveArea({ ...area, floor, map_room });
}

/** Settings > Facilities > Office map (#1816), for Super Admins. The layout stays in the database. */
export default function OfficeMapUpload() {
  const queryClient = useQueryClient();
  const picker = useRef(null);
  const { data: maps = [] } = useQuery({ queryKey: ["facilities", "maps"], queryFn: facilitiesService.listMaps });
  const { data: areas } = useQuery({ queryKey: ["facilities", "areas"], queryFn: facilitiesService.listAreas });
  const upload = useMutation({
    mutationFn: save,
    onSuccess: () => toast.success("Office map saved."),
    onError: (err) => toast.error(err.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["facilities"] }),
  });
  const missing = areas ? roomsWithoutArea(areas, maps) : [];

  return (
    <SettingsCard title="Office map" description="The 3D model on the Facilities page, one layout per floor.">
      <div className="space-y-4 p-5">
        <div className="flex flex-wrap items-center gap-3">
          <FileInput ref={picker} accept=".json,application/json" disabled={upload.isPending} onFiles={([file]) => upload.mutate(file)}>
            <Upload size={14} /> Choose file
          </FileInput>
          <p className="text-sm text-muted-foreground">
            {maps.length ? `Drawn: ${maps.map((m) => floorLabel(m.floor)).join(", ")}` : "No floor is drawn yet."}
          </p>
        </div>
        {missing.length > 0 && (
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-foreground">Rooms with no area</h3>
            <ul aria-label="Rooms with no area" className="space-y-1 text-sm text-muted-foreground">
              {missing.map(({ floor, names }) => (
                <li key={floor}><span className="font-medium text-foreground">{floorLabel(floor)}:</span> {names.join(", ")}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </SettingsCard>
  );
}
