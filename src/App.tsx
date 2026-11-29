import { Moku } from "./components/mascot/Moku";

export function App() {
  return (
    <main style={{ padding: 48 }}>
      <Moku state="idle" size={120} />
      <h1 style={{ fontFamily: "var(--font-display)" }}>墨軸 Inkspool</h1>
    </main>
  );
}
