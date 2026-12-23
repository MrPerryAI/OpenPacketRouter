import {useEffect, useState} from "react";

/** True on phone widths (the same as in style.css), where buttons fold into menus so the map starts near the top. */
export function usePhone() {
  const [phone, setPhone] = useState(() => matchMedia("(max-width: 700px)").matches);
  useEffect(() => {
    const m = matchMedia("(max-width: 700px)"), on = () => setPhone(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return phone;
}
