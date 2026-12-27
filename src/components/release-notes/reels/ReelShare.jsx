import { useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import toast from "react-hot-toast"
import { Link2, Share2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { FieldBox } from "@/components/ui/FieldBox"
import PeoplePicker from "@/components/ui/PeoplePicker"
import { Textarea } from "@/components/ui/textarea"
import { useAuth } from "@/context/AuthContext"
import { useEmployees } from "@/hooks/useEmployees"
import { copyLink } from "@/lib/copyCurrentLink"
import { employeeGroupService } from "@/services/employeeGroupService"
import { releaseReelService } from "@/services/releaseReelService"
import { refusal } from "@/utils/refusal"
import { resolvePeople } from "@/utils/resolvePeople"
import { reelPath } from "./reelPath"

/** Sends the reel to coworkers inside the ERP, or its link anywhere else. */
export default function ReelShare({ reel, onSent }) {
  const { user } = useAuth()
  const [who, setWho] = useState([])
  const [note, setNote] = useState("")
  const { data: employees = [] } = useEmployees()
  const { data: groups = [] } = useQuery({
    queryKey: ["employeeGroups", "all"],
    queryFn: () => employeeGroupService.list({ includeArchived: true }),
  })
  const people = resolvePeople(who, {
    employees,
    groupMembersById: Object.fromEntries(groups.map((g) => [g.id, { employeeIds: g.memberIds }])),
  }).filter((id) => id !== user?.id)

  const share = useMutation({
    mutationFn: () => releaseReelService.share(reel, people, note.trim()),
    onSuccess: (told) => {
      toast.success(told === 1 ? "Sent to 1 person." : `Sent to ${told} people.`)
      onSent()
    },
    onError: (error) => toast.error(refusal(error)),
  })
  const url = new URL(reelPath(reel.id), window.location.origin).href
  const shareElsewhere = () => navigator.share({ title: reel.title, url }).catch(() => {})

  return (
    <div className="space-y-3">
      <FieldBox label="Who to send it to" bare>
        <PeoplePicker value={who} onChange={setWho} allowDepartments disabled={share.isPending} />
      </FieldBox>
      <FieldBox label="Note" bare>
        <Textarea rows={2} maxLength={300} value={note} disabled={share.isPending} onChange={(e) => setNote(e.target.value)} />
      </FieldBox>
      <Button type="button" onClick={() => share.mutate()} disabled={share.isPending || people.length === 0} className="h-11 w-full">
        {share.isPending ? "Sending…" : people.length > 0 ? `Send to ${people.length} ${people.length === 1 ? "person" : "people"}` : "Send"}
      </Button>
      <div className="flex gap-2">
        <Button type="button" variant="outline" onClick={() => copyLink(url)} className="h-11 flex-1">
          <Link2 aria-hidden="true" /> Copy link
        </Button>
        {typeof navigator.share === "function" && (
          <Button type="button" variant="outline" onClick={shareElsewhere} className="h-11 flex-1">
            <Share2 aria-hidden="true" /> Other apps
          </Button>
        )}
      </div>
    </div>
  )
}
