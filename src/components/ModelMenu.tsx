import { effortName, findModel, modelName } from "../lib/models";
import type { Model } from "../lib/types";
import { MenuItem, MenuLabel } from "./ui";

export interface ModelChoice {
  model: string;
  effort: string;
}

const UNLISTED: Model[] = [{ id: "default", name: "Default", description: "What Claude Code would pick", full: "default", efforts: ["low", "medium", "high", "xhigh", "max"], older: false }];

export function modelText(models: Model[] | undefined, { model, effort }: ModelChoice) {
  return modelName(models, model) + (effort === "default" ? "" : ` · ${effortName(effort)}`);
}

/** What goes in a menu for choosing one chat's model, and how hard it thinks. */
export function ModelMenu({ models = UNLISTED, model, effort, onChange }: ModelChoice & { models?: Model[]; onChange: (patch: Partial<ModelChoice>) => void }) {
  const current = findModel(models, model);
  const { efforts } = current ?? models[0];
  const item = (m: Model) => (
    <MenuItem key={m.id} name={m.name} description={m.description} checked={m === current} onSelect={() => onChange({ model: m.id })} />
  );
  const older = models.filter((m) => m.older);
  return (
    <>
      {efforts.length > 0 && (
        <>
          <MenuLabel>Effort for this chat</MenuLabel>
          <div className="grid grid-cols-3 gap-1 px-1 pb-1.5">
            {["default", ...efforts].map((id) => (
              <button
                key={id}
                type="button"
                role="menuitemradio"
                aria-checked={id === effort}
                onClick={() => onChange({ effort: id })}
                className={`h-8 rounded-lg text-[0.8125rem] outline-none focus-visible:ring-2 focus-visible:ring-accent ${id === effort ? "bg-accent font-bold text-accent-ink" : "bg-bg text-muted hover:bg-hover hover:text-fg"}`}
              >
                {effortName(id)}
              </button>
            ))}
          </div>
        </>
      )}
      <MenuLabel>Model for this chat</MenuLabel>
      {models.filter((m) => !m.older).map(item)}
      {older.length > 0 && <MenuLabel>Older models</MenuLabel>}
      {older.map(item)}
    </>
  );
}
