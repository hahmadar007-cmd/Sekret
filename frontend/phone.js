import {
  getCountries,
  getCountryCallingCode,
  AsYouType,
  parsePhoneNumberFromString,
} from "libphonenumber-js/max";
const names = new Intl.DisplayNames(["en"], { type: "region" });
export const countries = getCountries()
  .map((id) => ({
    id,
    label: names.of(id),
    prefix: "+" + getCountryCallingCode(id),
  }))
  .sort((a, b) => a.label.localeCompare(b.label));
export function search(q) {
  const s = q.toLowerCase().trim();
  return countries.filter(
    (c) =>
      (c.label + " " + c.id).toLowerCase().includes(s) || c.prefix.includes(s),
  );
}
export function format(value, country) {
  const digits = value.replace(/\D/g, "").slice(0, 15);
  return new AsYouType(country).input(digits);
}
export function number(value, country) {
  const p = parsePhoneNumberFromString(value, country);
  return p?.country === country && p.isValid() ? p.number : null;
}
export const validName = (s) => /^[A-Za-z0-9_-]{1,32}$/.test(s);
