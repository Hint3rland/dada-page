/** Who I am in the editor: a name and a cursor colour, kept in this browser. */
const COLORS = ["#3B82F6", "#10B981", "#8B5CF6", "#EC4899", "#0EA5E9", "#14B8A6", "#6366F1", "#D946EF"];

export interface Me {
  name: string;
  color: string;
}

export function me(): Me {
  const saved = localStorage.getItem("dada-write-me");
  if (saved) return JSON.parse(saved);
  const fresh = {
    name: `Invité ${Math.floor(Math.random() * 90 + 10)}`,
    color: COLORS[Math.floor(Math.random() * COLORS.length)]!,
  };
  localStorage.setItem("dada-write-me", JSON.stringify(fresh));
  return fresh;
}

export function setMyName(name: string) {
  localStorage.setItem("dada-write-me", JSON.stringify({ ...me(), name }));
}
