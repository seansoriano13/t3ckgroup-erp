import { Card } from "@/components/ui/card";
import GreetingStrip from "./GreetingStrip.jsx";
import WaitingWork from "./WaitingWork.jsx";
import WhosIn from "../whos-in/WhosIn.jsx";

/** The top of the Dashboard (spec #2017, #2018): the person's photo and greeting, then what waits on them, then who is in. */
export default function DashboardCard() {
  return (
    <Card className="gap-0 py-0">
      <GreetingStrip />
      <WaitingWork />
      <WhosIn />
    </Card>
  );
}
