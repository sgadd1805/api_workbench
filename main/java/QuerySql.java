import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.PrintStream;
import java.lang.reflect.Array;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.GenericArrayType;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.lang.reflect.ParameterizedType;
import java.lang.reflect.Proxy;
import java.lang.reflect.Type;
import java.lang.reflect.WildcardType;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.jar.JarEntry;
import java.util.jar.JarFile;

/**
 * Asks a project's own Hibernate for the SQL of JPQL queries. There is no database: Hibernate gets a stand-in for a connection, which
 * writes down the SQL and the values and then refuses to run it. main/springquery.js compiles and starts this, in a program of its own.
 * In: Properties on stdin. Out: lines that begin with "AW", with their parts in Base64. Everything else the project prints goes to stderr.
 * For Java 8 and later, and JPA under javax or jakarta: so everything of theirs is called by reflection.
 */
public class QuerySql {
  static PrintStream out;
  static URLClassLoader loader;
  static String jpa;
  static final List<String> names = new ArrayList<>(); // every class of the project's own folders
  static final List<Class<?>> mapped = new ArrayList<>();
  static List<String[]> sent; // the values of the statement under way: index, kind, text
  static String sql;

  static void say(String... parts) {
    StringBuilder b = new StringBuilder("AW");
    for (String p : parts) b.append(' ').append(p == null ? "-" : "=" + Base64.getEncoder().encodeToString(p.getBytes(StandardCharsets.UTF_8)));
    out.println(b);
  }

  // ---- the stand-in for the database
  static Object none(Class<?> t) {
    if (!t.isPrimitive() || t == void.class) return t == String.class ? "" : null;
    return Array.get(Array.newInstance(t, 1), 0);
  }
  static Object fake(final Class<?> type, final Object[] array) {
    return Proxy.newProxyInstance(QuerySql.class.getClassLoader(), new Class<?>[] {type}, new InvocationHandler() {
      public Object invoke(Object self, Method m, Object[] a) throws Throwable {
        String n = m.getName();
        if (n.equals("hashCode")) return System.identityHashCode(self);
        if (n.equals("equals")) return self == a[0];
        if (n.equals("toString")) return array != null ? literal(array) : "stand-in";
        if (n.equals("prepareStatement")) { sql = (String) a[0]; sent = new ArrayList<>(); return fake(PreparedStatement.class, null); }
        if (n.equals("createArrayOf")) return fake(java.sql.Array.class, (Object[]) a[1]);
        if (n.equals("getArray") && array != null) return array;
        if (type == PreparedStatement.class && n.startsWith("execute")) throw new SQLException("This is only asked for its SQL");
        if (type == PreparedStatement.class && n.startsWith("set") && a != null && a.length >= 2 && a[0] instanceof Integer) { keep((Integer) a[0], n, a); return null; }
        if (n.equals("getDatabaseProductName")) return "PostgreSQL";
        if (n.equals("getDatabaseMajorVersion")) return 16;
        if (n.equals("isValid")) return true;
        Class<?> r = m.getReturnType();
        return r == Connection.class || r == DatabaseMetaData.class ? fake(r, null) : none(r);
      }
    });
  }
  static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss.nnnnnnnnnXXX");
  static String stamp(java.sql.Timestamp t, Object calendar) {
    ZoneId zone = calendar instanceof Calendar ? ((Calendar) calendar).getTimeZone().toZoneId() : ZoneId.systemDefault();
    return STAMP.format(t.toInstant().atZone(zone));
  }
  static void keep(int i, String setter, Object[] a) throws SQLException {
    Object v = a[1]; String kind, text;
    if (setter.equals("setNull") || v == null) { kind = "null"; text = null; }
    else if (v instanceof java.sql.Timestamp) { kind = "OffsetDateTime"; text = stamp((java.sql.Timestamp) v, a.length > 2 ? a[2] : null); }
    else if (v instanceof java.sql.Date) { kind = "LocalDate"; text = v.toString(); }
    else if (v instanceof java.sql.Time) { kind = "LocalTime"; text = v.toString(); }
    else if (v instanceof Instant) { kind = "OffsetDateTime"; text = STAMP.format(((Instant) v).atZone(ZoneOffset.UTC)); }
    else if (v instanceof OffsetDateTime) { kind = "OffsetDateTime"; text = STAMP.format((OffsetDateTime) v); }
    else if (v instanceof ZonedDateTime) { kind = "OffsetDateTime"; text = STAMP.format((ZonedDateTime) v); }
    else if (v instanceof byte[]) { StringBuilder b = new StringBuilder("\\x"); for (byte x : (byte[]) v) b.append(String.format("%02x", x)); kind = "bytes"; text = b.toString(); }
    else if (v instanceof java.sql.Array) { kind = "array"; text = v.toString(); }
    else if (v instanceof InputStream || v instanceof java.io.Reader || v instanceof java.sql.Blob || v instanceof java.sql.Clob) throw new SQLException("A value of this type can't be shown as text");
    else { kind = v.getClass().getSimpleName(); text = v.toString(); }
    while (sent.size() < i) sent.add(null);
    sent.set(i - 1, new String[] {kind, text});
  }
  static String literal(Object[] list) {
    StringBuilder b = new StringBuilder("{");
    for (Object x : list) { if (b.length() > 1) b.append(','); if (x == null) b.append("NULL"); else b.append('"').append(x.toString().replace("\\", "\\\\").replace("\"", "\\\"")).append('"'); }
    return b.append('}').toString();
  }

  // ---- the project's classes
  static boolean isMapped(byte[] bytes) {
    String s = new String(bytes, StandardCharsets.ISO_8859_1);
    for (String p : new String[] {"Ljakarta/persistence/", "Ljavax/persistence/"}) for (String a : new String[] {"Entity;", "MappedSuperclass;", "Embeddable;", "Converter;"}) if (s.contains(p + a)) return true;
    return false;
  }
  static byte[] all(InputStream in) throws IOException {
    java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream(); byte[] part = new byte[16384];
    for (int n; (n = in.read(part)) > 0;) b.write(part, 0, n);
    return b.toByteArray();
  }
  static void inFolder(final File root, File dir, List<String> found) throws IOException {
    File[] files = dir.listFiles(); if (files == null) return;
    for (File f : files) {
      if (f.isDirectory()) { inFolder(root, f, found); continue; }
      if (!f.getName().endsWith(".class") || f.getName().equals("module-info.class")) continue;
      String name = root.toPath().relativize(f.toPath()).toString().replace(File.separatorChar, '.').replaceAll("\\.class$", "");
      names.add(name); if (isMapped(Files.readAllBytes(f.toPath()))) found.add(name);
    }
  }
  static void inJar(File file, List<String> found) {
    try (JarFile jar = new JarFile(file)) {
      for (Enumeration<JarEntry> e = jar.entries(); e.hasMoreElements();) {
        JarEntry x = e.nextElement(); if (!x.getName().endsWith(".class") || x.getName().startsWith("META-INF/") || x.getName().equals("module-info.class")) continue;
        try (InputStream in = jar.getInputStream(x)) { if (isMapped(all(in))) found.add(x.getName().replace('/', '.').replaceAll("\\.class$", "")); }
      }
    } catch (IOException err) { /* not a jar that can be read: Hibernate says what is missing */ }
  }
  static boolean has(Class<?> c, String annotation) {
    for (java.lang.annotation.Annotation a : c.getAnnotations()) if (a.annotationType().getName().equals(jpa + annotation)) return true;
    return false;
  }
  static void load(List<String> found) {
    for (String n : found) {
      try {
        Class<?> c = Class.forName(n, false, loader);
        if (!mapped.contains(c) && (has(c, "Entity") || has(c, "MappedSuperclass") || has(c, "Embeddable") || has(c, "Converter"))) mapped.add(c);
      } catch (UnsupportedClassVersionError err) { throw err; } catch (ClassNotFoundException | LinkageError err) { System.err.println("Left out " + n + ": " + err); }
    }
  }
  // Only the entities that the queries name, and what those are made of: for a project where not all of them belong together
  static void types(Type t, Set<Class<?>> to) {
    if (t instanceof Class) { Class<?> c = (Class<?>) t; while (c.isArray()) c = c.getComponentType(); to.add(c); }
    else if (t instanceof ParameterizedType) { types(((ParameterizedType) t).getRawType(), to); for (Type x : ((ParameterizedType) t).getActualTypeArguments()) types(x, to); }
    else if (t instanceof WildcardType) for (Type x : ((WildcardType) t).getUpperBounds()) types(x, to);
    else if (t instanceof GenericArrayType) types(((GenericArrayType) t).getGenericComponentType(), to);
  }
  static List<Class<?>> needed(String text) {
    Set<Class<?>> keep = new LinkedHashSet<>(); Deque<Class<?>> todo = new ArrayDeque<>(); Set<String> words = new HashSet<>(Arrays.asList(text.split("[^\\w$]+")));
    for (Class<?> c : mapped) if (words.contains(c.getSimpleName()) || has(c, "Converter")) todo.add(c);
    while (!todo.isEmpty()) {
      Class<?> c = todo.poll(); if (!mapped.contains(c) || !keep.add(c)) continue;
      Set<Class<?>> near = new LinkedHashSet<>(); if (c.getSuperclass() != null) types(c.getGenericSuperclass(), near);
      try { for (Field f : c.getDeclaredFields()) types(f.getGenericType(), near); for (Method m : c.getDeclaredMethods()) types(m.getGenericReturnType(), near); } catch (LinkageError err) { /* as far as it goes */ }
      for (Class<?> x : mapped) if (x.getSuperclass() == c) near.add(x);
      todo.addAll(near);
    }
    return new ArrayList<>(keep);
  }

  // ---- Hibernate
  static Object make(String name) throws Exception { Constructor<?> c = Class.forName(name, true, loader).getDeclaredConstructor(); c.setAccessible(true); return c.newInstance(); }
  static boolean there(String name) { try { Class.forName(name, false, loader); return true; } catch (ClassNotFoundException | LinkageError err) { return false; } }
  static void naming(Class<?> type, Object cfg, String setter, String iface, String asked, String... usual) throws Exception {
    String name = asked; if (name == null) for (String u : usual) if (there(u)) { name = u; break; }
    if (name == null) return;
    type.getMethod(setter, Class.forName(iface, false, loader)).invoke(cfg, make(name));
  }
  static Object factory(Properties in, List<Class<?>> classes) throws Exception {
    Class<?> type = Class.forName("org.hibernate.cfg.Configuration", true, loader); Object cfg = type.getConstructor().newInstance();
    Properties to = (Properties) type.getMethod("getProperties").invoke(cfg);
    for (String k : in.stringPropertyNames()) if (k.startsWith("hib.")) to.put(k.substring(4), in.getProperty(k));
    if (to.getProperty("hibernate.dialect") == null) for (String d : new String[] {there("org.hibernate.dialect.PostgreSQL10Dialect") && !there("org.hibernate.query.sqm.SqmExpressible") ? "org.hibernate.dialect.PostgreSQL10Dialect" : "-", there("org.hibernate.dialect.PostgreSQL95Dialect") && !there("org.hibernate.query.sqm.SqmExpressible") ? "org.hibernate.dialect.PostgreSQL95Dialect" : "-", "org.hibernate.dialect.PostgreSQLDialect"}) if (there(d)) { to.put("hibernate.dialect", d); break; }
    String[][] fixed = {{"hibernate.hbm2ddl.auto", "none"}, {"hibernate.boot.allow_jdbc_metadata_access", "false"}, {"hibernate.temp.use_jdbc_metadata_defaults", "false"}, {"hibernate.cache.use_second_level_cache", "false"}, {"hibernate.cache.use_query_cache", "false"},
      {"javax.persistence.validation.mode", "none"}, {"jakarta.persistence.validation.mode", "none"}, {"hibernate.jpa_callbacks.enabled", "false"}, {"hibernate.integration.envers.enabled", "false"}, {"hibernate.search.enabled", "false"},
      {"hibernate.transaction.coordinator_class", "jdbc"}, {"hibernate.query.startup_check", "false"}, {"hibernate.generate_statistics", "false"}, {"hibernate.show_sql", "false"}, {"hibernate.use_sql_comments", "false"}, {"hibernate.format_sql", "false"}, {"hibernate.highlight_sql", "false"}};
    for (String[] f : fixed) to.put(f[0], f[1]);
    for (String k : new String[] {"hibernate.connection.url", "hibernate.connection.driver_class", "hibernate.connection.provider_class", "hibernate.cache.region.factory_class", "hibernate.multiTenancy", "hibernate.multi_tenant_connection_provider", "hibernate.tenant_identifier_resolver", "hibernate.physical_naming_strategy", "hibernate.implicit_naming_strategy", "hibernate.transaction.jta.platform"}) to.remove(k);
    to.put("hibernate.connection.datasource", fake(javax.sql.DataSource.class, null));
    boolean boot = there("org.springframework.boot.autoconfigure.orm.jpa.HibernateProperties") || there("org.springframework.boot.orm.jpa.hibernate.SpringImplicitNamingStrategy") || there("org.springframework.boot.hibernate.SpringImplicitNamingStrategy");
    String[] no = {}, strategies = {"org.springframework.boot.orm.jpa.hibernate.SpringPhysicalNamingStrategy", "org.hibernate.boot.model.naming.PhysicalNamingStrategySnakeCaseImpl", "org.hibernate.boot.model.naming.CamelCaseToUnderscoresNamingStrategy"};
    naming(type, cfg, "setPhysicalNamingStrategy", "org.hibernate.boot.model.naming.PhysicalNamingStrategy", in.getProperty("physical"), boot ? strategies : no);
    naming(type, cfg, "setImplicitNamingStrategy", "org.hibernate.boot.model.naming.ImplicitNamingStrategy", in.getProperty("implicit"), boot ? new String[] {"org.springframework.boot.orm.jpa.hibernate.SpringImplicitNamingStrategy", "org.springframework.boot.hibernate.SpringImplicitNamingStrategy"} : no);
    Method add = type.getMethod("addAnnotatedClass", Class.class), pack = type.getMethod("addPackage", String.class);
    for (Class<?> c : classes) add.invoke(cfg, c);
    for (String n : names) if (n.endsWith(".package-info")) try { pack.invoke(cfg, n.substring(0, n.length() - 13)); } catch (InvocationTargetException err) { System.err.println("Left out " + n + ": " + err.getCause()); }
    if (loader.getResource("META-INF/orm.xml") != null) type.getMethod("addResource", String.class).invoke(cfg, "META-INF/orm.xml");
    return type.getMethod("buildSessionFactory").invoke(cfg);
  }
  static Object call(Object on, String iface, String method, Class<?>[] types, Object... args) throws Exception { return Class.forName(iface, false, loader).getMethod(method, types).invoke(on, args); }

  // ---- values
  static Class<?> declared(String simple) {
    for (String n : names) if (n.endsWith("." + simple) || n.endsWith("$" + simple) || n.replace('$', '.').endsWith("." + simple)) try { Class<?> c = Class.forName(n, false, loader); if (c.isEnum() || has(c, "Entity")) return c; } catch (ClassNotFoundException | LinkageError err) { /* the next one */ }
    for (String p : new String[] {"java.lang.", "java.time.", "java.math.", "java.util."}) try { return Class.forName(p + simple, false, loader); } catch (ClassNotFoundException err) { /* the next one */ }
    switch (simple) { case "int": return Integer.class; case "long": return Long.class; case "short": return Short.class; case "byte": return Byte.class; case "double": return Double.class; case "float": return Float.class; case "boolean": return Boolean.class; case "char": return Character.class; default: return String.class; }
  }
  static ZonedDateTime moment(String s) {
    String t = s.trim().replaceFirst("^(\\d{4}-\\d{2}-\\d{2})\\s+", "$1T").replaceFirst("(T.*[+-]\\d{2})$", "$1:00"); if (t.matches("\\d{4}-\\d{2}-\\d{2}")) t += "T00:00";
    try { return ZonedDateTime.parse(t); } catch (DateTimeException err) { return LocalDateTime.parse(t).atZone(ZoneId.systemDefault()); }
  }
  @SuppressWarnings({"unchecked", "rawtypes"})
  static Object value(Object em, Class<?> t, String s) throws Exception {
    String v = s.trim();
    if (t.isPrimitive()) t = Array.get(Array.newInstance(t, 1), 0).getClass();
    if (t == String.class || t == Object.class || t == CharSequence.class) return s;
    if (t.isEnum()) return Enum.valueOf((Class) t, v);
    if (t == Character.class) return s.charAt(0);
    if (t == Boolean.class) { if (!v.matches("(?i)true|false")) throw new IllegalArgumentException("write true or false"); return Boolean.valueOf(v); }
    if (t == java.math.BigDecimal.class || t == Number.class) return new java.math.BigDecimal(v);
    if (t == java.math.BigInteger.class) return new java.math.BigInteger(v);
    if (Number.class.isAssignableFrom(t)) return t.getMethod("valueOf", String.class).invoke(null, v);
    if (t == UUID.class) return UUID.fromString(v);
    if (t == LocalDate.class) return LocalDate.parse(v.length() > 10 ? v.substring(0, 10) : v);
    if (t == LocalTime.class) return LocalTime.parse(v);
    if (t == LocalDateTime.class) { ZonedDateTime z = moment(v); return z.toLocalDateTime(); }
    if (t == OffsetDateTime.class) return moment(v).toOffsetDateTime();
    if (t == ZonedDateTime.class) return moment(v);
    if (t == Instant.class) return moment(v).toInstant();
    if (t == java.sql.Date.class) return java.sql.Date.valueOf(v);
    if (t == java.sql.Timestamp.class) return java.sql.Timestamp.from(moment(v).toInstant());
    if (t == java.util.Date.class) return java.util.Date.from(moment(v).toInstant());
    if (t == Calendar.class) return GregorianCalendar.from(moment(v));
    if (has(t, "Entity")) { // given by its id
      Object meta = call(em, jpa + "EntityManager", "getMetamodel", new Class<?>[0]), e = call(meta, jpa + "metamodel.Metamodel", "entity", new Class<?>[] {Class.class}, t), id = call(e, jpa + "metamodel.IdentifiableType", "getIdType", new Class<?>[0]);
      Object key = value(em, (Class<?>) call(id, jpa + "metamodel.Type", "getJavaType", new Class<?>[0]), s);
      return call(em, jpa + "EntityManager", "getReference", new Class<?>[] {Class.class, Object.class}, t, key);
    }
    for (String m : new String[] {"valueOf", "fromString", "parse", "of", "from"}) for (Class<?> p : new Class<?>[] {String.class, CharSequence.class}) try { Method f = t.getMethod(m, p); if (Modifier.isStatic(f.getModifiers()) && t.isAssignableFrom(f.getReturnType())) return f.invoke(null, v); } catch (NoSuchMethodException err) { /* the next one */ }
    try { Constructor<?> c = t.getDeclaredConstructor(String.class); c.setAccessible(true); return c.newInstance(v); } catch (NoSuchMethodException err) { throw new IllegalArgumentException("a " + t.getSimpleName() + " can't be made from text"); }
  }
  static Throwable cause(Throwable err) { while (err instanceof InvocationTargetException && err.getCause() != null) err = err.getCause(); return err; }
  static String told(Throwable err) {
    StringBuilder b = new StringBuilder(); String last = "";
    for (Throwable t = cause(err); t != null && b.length() < 1500; t = t.getCause()) { String m = t.getMessage() == null ? t.getClass().getSimpleName() : t instanceof LinkageError || t instanceof ClassNotFoundException ? t.getClass().getSimpleName() + ": " + t.getMessage() : t.getMessage(); if (!last.contains(m)) b.append(b.length() > 0 ? "\n" : "").append(m); last = m; if (t.getCause() == t) break; }
    return b.toString();
  }

  static String entityName(Object em, String simple) throws Exception {
    Object meta = call(em, jpa + "EntityManager", "getMetamodel", new Class<?>[0]);
    for (Object e : (Set<?>) call(meta, jpa + "metamodel.Metamodel", "getEntities", new Class<?>[0])) { Class<?> c = (Class<?>) call(e, jpa + "metamodel.Type", "getJavaType", new Class<?>[0]); if (c != null && c.getSimpleName().equals(simple)) return (String) call(e, jpa + "metamodel.EntityType", "getName", new Class<?>[0]); }
    return simple;
  }
  static void ask(Object em, Properties in, String q) throws Exception {
    String text = in.getProperty(q + ".text").replace("#{#entityName}", entityName(em, in.getProperty("entity", ""))), query = jpa + "Query";
    Object made = call(em, jpa + "EntityManager", "createQuery", new Class<?>[] {String.class}, text);
    for (Object p : (Set<?>) call(made, query, "getParameters", new Class<?>[0])) {
      String name = (String) call(p, jpa + "Parameter", "getName", new Class<?>[0]), b = "b." + name; Class<?> t = null;
      try { t = (Class<?>) call(p, jpa + "Parameter", "getParameterType", new Class<?>[0]); } catch (InvocationTargetException err) { /* it isn't known: what the Java code says */ }
      String says = in.getProperty(b + ".type", "");
      if (t == null || t == Object.class || Collection.class.isAssignableFrom(t) || t.isInterface()) t = declared(says);
      boolean many = in.getProperty(b + ".many") != null; int n = Integer.parseInt(in.getProperty(b + ".n", "-1")); Object v = null;
      if (n >= 0) {
        List<Object> list = new ArrayList<>();
        for (int i = 0; i < n; i++) try { list.add(value(em, t, in.getProperty(b + "." + i))); } catch (Exception err) { Throwable c = cause(err); throw new IllegalArgumentException("\u0001" + name + "\u0001" + t.getSimpleName() + "\u0001" + (c.getMessage() == null ? c.getClass().getSimpleName() : c.getMessage())); }
        v = many ? list : list.get(0);
      }
      call(made, query, "setParameter", new Class<?>[] {String.class, Object.class}, name, v);
    }
    sql = null; sent = new ArrayList<>(); Exception problem = null;
    try { call(made, query, "getResultList", new Class<?>[0]); } catch (Exception err) { problem = err; }
    if (sql == null) throw problem != null ? problem : new IllegalStateException("Hibernate made no SQL of this query");
    for (String[] v : sent) if (v == null) throw problem != null ? problem : new IllegalStateException("Hibernate left out a value");
    List<String> line = new ArrayList<>(Arrays.asList("sql", q, sql)); for (String[] v : sent) { line.add(v[0]); line.add(v[1]); }
    say(line.toArray(new String[0]));
  }

  public static void main(String[] args) throws Exception {
    out = new PrintStream(System.out, true, "UTF-8"); System.setOut(System.err);
    try { run(); } catch (Throwable err) { Throwable c = cause(err); say("failed", c.getClass().getSimpleName(), told(err)); }
    out.flush(); Runtime.getRuntime().halt(0); // the project's own threads would keep it going
  }
  static void run() throws Throwable {
    Properties in = new Properties(); in.load(System.in);
    List<URL> urls = new ArrayList<>(); List<File> dirs = new ArrayList<>(), jars = new ArrayList<>();
    for (int i = 0; in.getProperty("cp." + i) != null; i++) { File f = new File(in.getProperty("cp." + i)); urls.add(f.toURI().toURL()); (f.isDirectory() ? dirs : jars).add(f); }
    loader = new URLClassLoader(urls.toArray(new URL[0]), ClassLoader.getSystemClassLoader().getParent()); Thread.currentThread().setContextClassLoader(loader);
    if (!there("org.hibernate.cfg.Configuration")) { say("failed", "NoHibernate", ""); return; }
    jpa = there("jakarta.persistence.EntityManager") ? "jakarta.persistence." : "javax.persistence.";
    List<String> found = new ArrayList<>(); for (File d : dirs) inFolder(d, d, found);
    load(found);
    List<String> inJars = new ArrayList<>(); for (File j : jars) if (in.getProperty("skip") == null || !j.getName().matches(in.getProperty("skip"))) inJar(j, inJars);
    load(inJars);
    if (mapped.isEmpty()) { say("failed", "NoEntities", ""); return; }
    StringBuilder texts = new StringBuilder(in.getProperty("entity", "")); int n = 0; for (; in.getProperty("q" + n + ".text") != null; n++) texts.append(' ').append(in.getProperty("q" + n + ".text"));
    Object factory; Throwable first = null;
    try { factory = factory(in, mapped); } catch (Exception | LinkageError err) {
      first = err; List<Class<?>> some = needed(texts.toString()); if (some.isEmpty() || some.size() == mapped.size()) throw err;
      try { factory = factory(in, some); } catch (Exception | LinkageError again) { throw first; }
    }
    Object em = call(factory, jpa + "EntityManagerFactory", "createEntityManager", new Class<?>[0]);
    Package p = Class.forName("org.hibernate.cfg.Configuration", false, loader).getPackage(); String version = null;
    try { version = (String) Class.forName("org.hibernate.Version", true, loader).getMethod("getVersionString").invoke(null); } catch (Exception err) { version = p == null ? null : p.getImplementationVersion(); }
    say("hibernate", version);
    for (int i = 0; i < n; i++) try { ask(em, in, "q" + i); } catch (Exception | LinkageError err) { Throwable c = cause(err); say("error", "q" + i, c.getClass().getSimpleName(), told(err)); }
  }
}
