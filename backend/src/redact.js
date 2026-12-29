const luhn = (d) => {
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
};
/** Second line of defence: the keyboard already refuses sensitive fields and strips these itself. */
export function redact(text) {
  return text
    .replace(/(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g, (m) => (luhn(m.replace(/\D/g, '')) ? '[card number removed]' : m))
    .replace(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?\b/g, '[account number removed]')
    .replace(/\b(cvv|cvc|pin|otp|passcode|password|passwort|mot de passe)\b(\s*(?:is|=|:)?\s*)\S+/gi, '$1$2[removed]');
}
