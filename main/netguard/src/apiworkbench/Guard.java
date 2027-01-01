package apiworkbench;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.lang.instrument.ClassFileTransformer;
import java.lang.instrument.Instrumentation;
import java.net.ConnectException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.SocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.ProtectionDomain;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

// -javaagent:guard.jar=<folder> (main/netguard.js): a Java program reaches only the addresses in <folder>/allow.txt. Each of its
// connections is checked where Java itself makes it, so the program and its libraries stay as they are. Libraries with network code
// of their own (AWS's CRT client, Netty's epoll) don't come by here.
//
// allow.txt: a line for each address, "host:port", with * as any port, *.example.com for all names below it, and "local" for this computer.
// <folder>/java-*.txt, one for each program, tab separated: "guarded, name, Java version, checks in place, checks wanted",
// "refused, host, port, tries so far", "allowed, IP address, port", "problem, text".
// Java 8 bytecode and no libraries. The jar is on the boot class path, so that Java's own classes can call check(). Built by build.sh.
public final class Guard {
  private static final Map<String, String[]> TARGETS = new HashMap<String, String[]>();
  private static final Map<String, Integer> refused = new HashMap<String, Integer>();
  private static final Set<String> allowed = new HashSet<String>();
  private static List<String> allow = new ArrayList<String>();
  private static File report;

  static {
    TARGETS.put("java/net/Socket", new String[] {"connect(Ljava/net/SocketAddress;I)V"});
    TARGETS.put("sun/nio/ch/SocketChannelImpl", new String[] {"connect(Ljava/net/SocketAddress;)Z", "blockingConnect(Ljava/net/SocketAddress;J)V"});
    TARGETS.put("sun/nio/ch/AsynchronousSocketChannelImpl", new String[] {"connect(Ljava/net/SocketAddress;)Ljava/util/concurrent/Future;", "connect(Ljava/net/SocketAddress;Ljava/lang/Object;Ljava/nio/channels/CompletionHandler;)V"});
  }

  public static void premain(String folder, Instrumentation inst) throws Exception {
    String command = System.getProperty("sun.java.command", "");
    if (command.startsWith("org.jetbrains.kotlin.daemon.")) return; // a compiler that stays for later builds, which aren't this run
    report = File.createTempFile("java-", ".txt", new File(folder));
    for (String s : Files.readAllLines(new File(folder, "allow.txt").toPath(), StandardCharsets.UTF_8)) if (!s.trim().isEmpty()) allow.add(s.trim().toLowerCase(Locale.ROOT));
    final Set<String> done = Collections.synchronizedSet(new TreeSet<String>());
    inst.addTransformer(new ClassFileTransformer() {
      public byte[] transform(ClassLoader loader, String name, Class<?> c, ProtectionDomain d, byte[] code) {
        String[] methods = loader == null && name != null ? TARGETS.get(name) : null;
        if (methods == null) return null;
        try {
          byte[] out = Patch.apply(code, new HashSet<String>(Arrays.asList(methods)));
          done.add(name);
          return out;
        } catch (Throwable t) { write("problem\t" + name + ": " + t); return null; }
      }
    }, true);
    for (String name : TARGETS.keySet()) {
      Class<?> c = Class.forName(name.replace('/', '.'), false, null);
      if (!done.contains(name)) inst.retransformClasses(c);
    }
    write("guarded\t" + nameOf(command) + "\t" + System.getProperty("java.version") + "\t" + done.size() + "\t" + TARGETS.size());
    // Half a guard would let calls through without a word.
    if (done.size() < TARGETS.size()) throw new IllegalStateException("API Workbench can't limit this Java version's connections, so the program was not started");
  }

  // The main class or jar, without its arguments: they can hold a password.
  private static String nameOf(String command) {
    String s = command.replaceAll("(?i)(\\.jar)(\\s.*)?$", "$1");
    if (s.equals(command) && !s.toLowerCase(Locale.ROOT).endsWith(".jar")) s = s.split("\\s", 2)[0];
    s = s.substring(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1);
    return s.toLowerCase(Locale.ROOT).endsWith(".jar") ? s : s.substring(s.lastIndexOf('.') + 1);
  }

  private static synchronized void write(String line) {
    // Not a channel: one is closed when its thread is interrupted
    try (FileOutputStream out = new FileOutputStream(report, true)) { out.write((line.replace('\n', ' ') + "\n").getBytes(StandardCharsets.UTF_8)); } catch (IOException e) { /* the run is over, and its folder gone */ }
  }

  private static boolean fits(String host, InetAddress ip, int port) {
    boolean local = ip != null && (ip.isLoopbackAddress() || ip.isAnyLocalAddress());
    String address = ip == null ? "" : bare(ip);
    for (String a : allow) {
      int i = a.lastIndexOf(':');
      String h = a.substring(0, i), p = a.substring(i + 1);
      if (!p.equals("*") && !p.equals(String.valueOf(port))) continue;
      if (h.equals("local") ? local : h.startsWith("*.") ? host.endsWith(h.substring(1)) : h.equals(host) || h.equals(address)) return true;
    }
    return false;
  }
  private static String bare(InetAddress ip) { String s = ip.getHostAddress(); int i = s.indexOf('%'); return i < 0 ? s : s.substring(0, i); }

  // Called first thing by each of TARGETS.
  public static void check(SocketAddress to) throws ConnectException {
    if (!(to instanceof InetSocketAddress)) return;
    InetSocketAddress a = (InetSocketAddress) to;
    InetAddress ip = a.getAddress();
    String host = a.getHostString().toLowerCase(Locale.ROOT);
    int port = a.getPort();
    if (fits(host, ip, port)) {
      if (ip == null || ip.isLoopbackAddress()) return;
      String line = "allowed\t" + bare(ip) + "\t" + port;
      synchronized (allowed) { if (!allowed.add(line)) return; }
      write(line);
      return;
    }
    if (ip != null && ip.isLoopbackAddress() && isPipe()) return;
    String key = host + "\t" + port;
    int n;
    synchronized (refused) { Integer was = refused.get(key); n = was == null ? 1 : was + 1; refused.put(key, n); }
    if (n <= 20 || n % 100 == 0) write("refused\t" + key + "\t" + n);
    throw new ConnectException("Blocked by API Workbench: " + host + ":" + port + " is not on the list of what this run may reach");
  }

  // On Windows, Java wakes its own threads through a connection to itself.
  private static boolean isPipe() {
    for (StackTraceElement e : new Throwable().getStackTrace()) if (e.getClassName().startsWith("sun.nio.ch.PipeImpl")) return true;
    return false;
  }
}
