import java.lang.reflect.InvocationTargetException;
import java.net.*;
import java.nio.channels.*;

// Calls <address> <port> <way>…: connects in each way, and prints "way reached" or "way refused".
public class Calls {
  interface Way { void go(String host, int port) throws Exception; }
  public static void main(String[] a) throws Exception {
    String host = a[0]; int port = Integer.parseInt(a[1]);
    Selector.open().close(); // on Windows, Java connects to itself for this
    run("Socket", host, port, new Way() { public void go(String h, int p) throws Exception { new Socket(h, p).close(); } });
    run("URLConnection", host, port, new Way() { public void go(String h, int p) throws Exception { ((HttpURLConnection) new URL("http://" + h + ":" + p).openConnection(Proxy.NO_PROXY)).getResponseCode(); } });
    run("SocketChannel", host, port, new Way() { public void go(String h, int p) throws Exception { SocketChannel.open(new InetSocketAddress(h, p)).close(); } });
    run("ChannelSocket", host, port, new Way() { public void go(String h, int p) throws Exception { SocketChannel c = SocketChannel.open(); c.socket().connect(new InetSocketAddress(h, p), 2000); c.close(); } });
    run("AsyncChannel", host, port, new Way() { public void go(String h, int p) throws Exception { AsynchronousSocketChannel.open().connect(new InetSocketAddress(h, p)).get(); } });
    try { Class.forName("java.net.http.HttpClient"); } catch (ClassNotFoundException e) { return; } // Java 8
    run("HttpClient", host, port, new Way() { public void go(String h, int p) throws Exception {
      Class<?> client = Class.forName("java.net.http.HttpClient"), request = Class.forName("java.net.http.HttpRequest"), builder = Class.forName("java.net.http.HttpRequest$Builder"), handler = Class.forName("java.net.http.HttpResponse$BodyHandler");
      Object r = builder.getMethod("build").invoke(request.getMethod("newBuilder", URI.class).invoke(null, URI.create("http://" + h + ":" + p)));
      try { client.getMethod("send", request, handler).invoke(client.getMethod("newHttpClient").invoke(null), r, Class.forName("java.net.http.HttpResponse$BodyHandlers").getMethod("discarding").invoke(null)); }
      catch (InvocationTargetException e) { throw (Exception) e.getCause(); }
    } });
  }
  static void run(String name, String host, int port, Way w) {
    String how = "reached";
    try { w.go(host, port); } catch (Exception e) { how = String.valueOf(e).contains("Blocked by API Workbench") ? "refused" : "failed: " + e; }
    System.out.println(name + " " + how);
  }
}
