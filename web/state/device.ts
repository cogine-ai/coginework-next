// This is the public pairing ID, never the credential used to connect.
export function deviceCode(id: string) {
  return id.length > 14 ? id.slice(0, 8) + '…' + id.slice(-4) : id
}
