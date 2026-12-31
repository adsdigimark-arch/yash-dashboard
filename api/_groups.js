// The same creative runs under many ad ids ("AD-02-Jay Maharashtra - 29 April", "... – Copy").
// groupName() gives them one shared name so results add up per creative.
// Known creatives first; any new ad falls back to its name without number, date and "Copy".
const KNOWN = [
  [/ja[yi] maha/, 'Jay Maharashtra'], [/coaches/, 'Coaches Consultants'], [/imagine if you/, 'Imagine If You Got'],
  [/import export lead/, 'Import Export Lead Generate'], [/high quality app/, 'Linkedin High Quality Appointments'],
  [/high qualified app|5- qualified/, 'High Qualified Appointments'], [/buyers app/, 'Buyers Appointment'],
  [/personal brand/, 'Personal Brand'], [/ads tumchay/, 'Ads Tumchay Linkedin'], [/lakh/, 'Earn Lakh Rupees'],
  [/2026 calender/, '2026 Calendar'], [/interior designer rev/, 'Interior Designer Revenue'], [/b2b linkedin/, 'B2B Linkedin'],
  [/not just/, 'Linkedin Not Just'], [/export & import/, 'Export & Import'], [/high ticket sales/, 'High Ticket Sales Closers'],
];
export function groupName(name) {
  const n = String(name || '').replace(/–/g, '-').trim();
  for (const [re, g] of KNOWN) if (re.test(n.toLowerCase())) return g;
  return n.replace(/^(AD|C)[- ]*\d+\s*-?\s*/, '').replace(/\s*-\s*Copy$/, '')
    .replace(/\s*-\s*\d{1,2} [A-Za-z]{3,5}( \d+)?$/, '').trim() || n || '(unnamed ad)';
}
