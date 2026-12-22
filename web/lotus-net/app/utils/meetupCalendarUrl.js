// RFC 5545 text escaping, UTC date-times and content-line folding.
export function meetupCalendarUrl(meetup) {
  const { duration = 'PT1H', location, agenda, sequence } = meetup
  const text = value => value.replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/[,;]/g, '\\$&')
  const stamp = date => date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  const start = new Date(meetup.starts)
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Lotus//Meetups//EN',
    'BEGIN:VEVENT', `UID:${meetup.id}@lotus.net`, `DTSTAMP:${stamp(new Date())}`,
    `DTSTART:${stamp(start)}`, `SUMMARY:${text(meetup.title)}`,
    ...(duration ? [`DURATION:${duration}`] : []),
    ...(location !== undefined ? [`LOCATION:${text(location)}`] : []),
    ...(agenda !== undefined ? [`DESCRIPTION:${text(agenda)}`] : []),
    ...(sequence !== undefined ? [`SEQUENCE:${sequence}`] : []),
    'END:VEVENT', 'END:VCALENDAR',
  ]
  const encoder = new TextEncoder()
  const folded = lines.map(line => {
    let result = ''
    let bytes = 0
    for (const character of line) {
      const size = encoder.encode(character).length
      if (bytes + size > 75) {
        result += '\r\n '
        bytes = 1
      }
      result += character
      bytes += size
    }
    return result
  })
  return 'data:text/calendar;charset=utf-8,' + encodeURIComponent(folded.join('\r\n') + '\r\n')
}
