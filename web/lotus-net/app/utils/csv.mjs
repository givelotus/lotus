// A spreadsheet runs a cell that starts with one of these as a formula, and a
// member chooses what their own row says. The quote in front makes it text.
const cell = (value) => {
  const text = String(value ?? '')
  return `"${(/^[=+\-@\t\r\n]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`
}

// The mark at the start tells Excel that the file is UTF-8.
export const toCsv = rows => '\uFEFF' + rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n'
