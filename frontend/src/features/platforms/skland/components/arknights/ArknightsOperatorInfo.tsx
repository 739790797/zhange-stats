import { ArknightsOperatorRolePicker } from "./ArknightsOperatorRolePicker";
import { ArknightsReleaseCatalog } from "./ArknightsReleaseCatalog";
import { ArknightsPortraitOwnership, useArknightsOperatorRole } from "./useArknightsOperatorRole";

export function ArknightsOperatorInfo() {
  const role = useArknightsOperatorRole();
  return (
    <>
      <ArknightsOperatorRolePicker role={role} />
      <ArknightsPortraitOwnership.Provider value={{ uid: role.uid, owned: role.owned }}>
        <ArknightsReleaseCatalog />
      </ArknightsPortraitOwnership.Provider>
    </>
  );
}
