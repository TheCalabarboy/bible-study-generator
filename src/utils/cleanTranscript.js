// Removes the timestamp-only lines YouTube adds when a transcript is copied
// ("0:00", "1:05:30", "0 seconds", "1 minute, 5 seconds").
const CLOCK = /^\d{1,2}:\d{2}(:\d{2})?$/;
const SPOKEN = /^\d+ (hours?|minutes?|seconds?)(, \d+ (minutes?|seconds?))*$/i;

export function cleanTranscript(text = '') {
  return (text || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => {
      const t = line.trim();
      return !CLOCK.test(t) && !SPOKEN.test(t);
    })
    .join('\n')
    .trim();
}
