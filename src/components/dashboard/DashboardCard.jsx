import { Card } from "@/components/ui/card";
import GreetingStrip from "./GreetingStrip.jsx";
import WaitingWork from "./WaitingWork.jsx";

/** The top of the Dashboard (spec #2017, #2018): the person's photo and greeting, then what waits on them. */
export default function DashboardCard() {
  return (
    <Card className="gap-0 py-0">
      <GreetingStrip />
      <WaitingWork />
    </Card>
  );
}
