// A windowless copy of a console program: flips the subsystem field in the Windows executable header.
export function windowless(exe) {
  const out = Buffer.from(exe);
  const pe = out.readUInt16LE(0) === 0x5a4d ? out.readUInt32LE(0x3c) : -1;
  if (pe < 0 || out.readUInt32LE(pe) !== 0x4550) throw new Error("not a Windows executable");
  const at = pe + 24 + 68; // signature + file header, then the Subsystem field of the optional header
  if (out.readUInt16LE(at) !== 3) throw new Error("expected a console program");
  out.writeUInt16LE(2, at);
  return out;
}
