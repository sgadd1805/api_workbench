package apiworkbench;
import java.io.*;
import java.util.*;
// Puts "Guard.check(first argument)" at the start of some methods of a class file. It is 4 bytes, so that the padding of switches stays right.
final class Patch {
  static final int N = 4;
  static byte[] apply(byte[] b, Set<String> methods) throws IOException {
    DataInputStream in = new DataInputStream(new ByteArrayInputStream(b)); ByteArrayOutputStream bo = new ByteArrayOutputStream(); DataOutputStream out = new DataOutputStream(bo);
    out.writeInt(in.readInt()); out.writeInt(in.readInt());
    int n = in.readUnsignedShort(); String[] utf = new String[n];
    out.writeShort(n + 6);
    for (int i = 1; i < n; i++) {
      int tag = in.readUnsignedByte(); out.writeByte(tag);
      if (tag == 1) { utf[i] = in.readUTF(); out.writeUTF(utf[i]); }
      else { copy(in, out, tag == 15 ? 3 : tag == 7 || tag == 8 || tag == 16 || tag == 19 || tag == 20 ? 2 : tag == 5 || tag == 6 ? 8 : 4); if (tag == 5 || tag == 6) i++; }
    }
    out.writeByte(1); out.writeUTF("apiworkbench/Guard"); out.writeByte(7); out.writeShort(n);
    out.writeByte(1); out.writeUTF("check"); out.writeByte(1); out.writeUTF("(Ljava/net/SocketAddress;)V");
    out.writeByte(12); out.writeShort(n + 2); out.writeShort(n + 3); out.writeByte(10); out.writeShort(n + 1); out.writeShort(n + 4);
    copy(in, out, 6); int c = in.readUnsignedShort(); out.writeShort(c); copy(in, out, c * 2);
    Set<String> left = new HashSet<String>(methods);
    for (int kind = 0; kind < 2; kind++) {
      int m = in.readUnsignedShort(); out.writeShort(m);
      while (m-- > 0) {
        out.writeShort(in.readUnsignedShort()); int name = in.readUnsignedShort(), desc = in.readUnsignedShort(); out.writeShort(name); out.writeShort(desc);
        String key = utf[name] + utf[desc]; boolean hit = kind == 1 && left.remove(key);
        int a = in.readUnsignedShort(); out.writeShort(a);
        while (a-- > 0) { int an = in.readUnsignedShort(); byte[] d = new byte[in.readInt()]; in.readFully(d); if (hit && "Code".equals(utf[an])) d = code(d, utf, n + 5); out.writeShort(an); out.writeInt(d.length); out.write(d); }
      }
    }
    byte[] rest = new byte[in.available()]; in.readFully(rest); out.write(rest);
    left.remove("blockingConnect(Ljava/net/SocketAddress;J)V"); // not in every Java version
    if (!left.isEmpty()) throw new IOException("not found: " + left);
    return bo.toByteArray();
  }
  static void copy(DataInputStream in, DataOutputStream out, int n) throws IOException { byte[] x = new byte[n]; in.readFully(x); out.write(x); }
  static byte[] code(byte[] d, String[] utf, int ref) throws IOException {
    DataInputStream in = new DataInputStream(new ByteArrayInputStream(d)); ByteArrayOutputStream bo = new ByteArrayOutputStream(); DataOutputStream out = new DataOutputStream(bo);
    out.writeShort(Math.max(1, in.readUnsignedShort())); out.writeShort(in.readUnsignedShort());
    int len = in.readInt(); out.writeInt(len + N); out.writeByte(0x2b); out.writeByte(0xb8); out.writeShort(ref); copy(in, out, len);
    int e = in.readUnsignedShort(); out.writeShort(e); while (e-- > 0) { for (int i = 0; i < 3; i++) out.writeShort(in.readUnsignedShort() + N); out.writeShort(in.readUnsignedShort()); }
    int a = in.readUnsignedShort(); ByteArrayOutputStream ab = new ByteArrayOutputStream(); DataOutputStream ao = new DataOutputStream(ab); int kept = 0;
    while (a-- > 0) {
      int an = in.readUnsignedShort(); byte[] x = new byte[in.readInt()]; in.readFully(x);
      if (!"StackMapTable".equals(utf[an])) continue; // line numbers and variable names: only for debugging
      x = frames(x); ao.writeShort(an); ao.writeInt(x.length); ao.write(x); kept++;
    }
    out.writeShort(kept); out.write(ab.toByteArray()); return bo.toByteArray();
  }
  static byte[] frames(byte[] d) throws IOException {
    DataInputStream in = new DataInputStream(new ByteArrayInputStream(d)); ByteArrayOutputStream bo = new ByteArrayOutputStream(); DataOutputStream out = new DataOutputStream(bo);
    int n = in.readUnsignedShort(); out.writeShort(n);
    for (int i = 0; i < n; i++) {
      int t = in.readUnsignedByte(), add = i == 0 ? N : 0;
      if (t < 64) { if (t + add < 64) out.writeByte(t + add); else { out.writeByte(251); out.writeShort(t + add); } continue; }
      if (t < 128) { if (t + add < 128) out.writeByte(t + add); else { out.writeByte(247); out.writeShort(t - 64 + add); } types(in, out, 1); continue; }
      out.writeByte(t); out.writeShort(in.readUnsignedShort() + add);
      if (t == 247) types(in, out, 1); else if (t > 251 && t < 255) types(in, out, t - 251);
      else if (t == 255) for (int k = 0; k < 2; k++) { int c = in.readUnsignedShort(); out.writeShort(c); types(in, out, c); }
    }
    return bo.toByteArray();
  }
  static void types(DataInputStream in, DataOutputStream out, int n) throws IOException {
    while (n-- > 0) { int t = in.readUnsignedByte(); out.writeByte(t); if (t == 7) out.writeShort(in.readUnsignedShort()); else if (t == 8) out.writeShort(in.readUnsignedShort() + N); }
  }
}
