"use client";

import { useState, type ReactNode } from "react";
import { customChoices, defaultCustomDesign, validCharacterName, type CustomDesign } from "@/lib/custom-team";

export function CustomTeamEditor({ initial, preview, onChoose, submitLabel = "Play with custom character" }: {
  initial?: CustomDesign;
  preview: (design: CustomDesign) => ReactNode;
  onChoose: (design: CustomDesign) => void;
  submitLabel?: string;
}) {
  const [design, setDesign] = useState<CustomDesign>(() => ({ ...defaultCustomDesign, ...initial }));
  const [nameError, setNameError] = useState(false);

  function update<Field extends keyof CustomDesign>(field: Field, value: CustomDesign[Field]) {
    setDesign(current => ({ ...current, [field]: value }));
  }
  function select<Field extends keyof typeof customChoices>(field: Field, label: string) {
    return <label>{label}<select value={design[field]} onChange={event => update(field, event.target.value as CustomDesign[Field])}>
      {customChoices[field].map(option => <option key={option} value={option}>{option}</option>)}
    </select></label>;
  }
  function color(field: "skin" | "hair" | "jerseyColor" | "shoeColor", label: string) {
    return <label>{label}<input type="color" value={design[field]} onChange={event => update(field, event.target.value)} /></label>;
  }
  return <form className="custom-team-editor" onSubmit={event => {
    event.preventDefault();
    if (!validCharacterName(design.name)) { setNameError(true); return; }
    onChoose({ ...design, name: design.name.trim() });
  }}>
    <aside className="custom-team-preview" aria-label="Character preview">
      {preview(design)}
      <strong>{design.name.trim() || "Your character"}</strong>
    </aside>
    <div className="custom-team-fields">
      <label>Character name<input
        value={design.name} maxLength={24} required placeholder="Enter a name" aria-invalid={nameError}
        onChange={event => { update("name", event.target.value); setNameError(false); }}
      /></label>
      {nameError && <p role="alert">Use up to 24 letters or numbers. Spaces, periods, apostrophes and hyphens are allowed.</p>}
      <fieldset><legend>Face</legend>
        {select("headSize", "Head size")}{color("skin", "Skin tone")}{select("eyes", "Eye shape")}{select("nose", "Nose shape")}
        {select("eyebrows", "Eyebrows")}{select("mouth", "Mouth")}
      </fieldset>
      <fieldset><legend>Hair</legend>
        {color("hair", "Hair colour")}{select("hairstyle", "Hairstyle")}{select("hairVolume", "Hair volume")}
      </fieldset>
      <fieldset><legend>Kit</legend>
        {select("kit", "Shirt style")}{color("jerseyColor", "Shirt colour")}
        <label>Shirt number<input type="number" min={0} max={99} step={1} required value={Number.isNaN(design.jerseyNumber) ? "" : design.jerseyNumber}
          onChange={event => update("jerseyNumber", event.target.valueAsNumber)} /></label>
        {select("shoes", "Shoe style")}{color("shoeColor", "Shoe colour")}
      </fieldset>
      <fieldset><legend>Accessories</legend>
        {select("headwear", "Headwear")}
        <label className="custom-team-toggle"><input type="checkbox" checked={design.sunglasses}
          onChange={event => update("sunglasses", event.target.checked)} />Sunglasses</label>
        <label className="custom-team-toggle"><input type="checkbox" checked={design.necklace}
          onChange={event => update("necklace", event.target.checked)} />Necklace</label>
      </fieldset>
      <button type="submit" className="arena-button">{submitLabel}</button>
    </div>
  </form>;
}
