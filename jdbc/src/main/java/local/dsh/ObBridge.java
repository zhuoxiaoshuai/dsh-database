package local.dsh;

import com.google.gson.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.sql.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicLong;

/** Private stdio protocol. No credentials in argv, no listening sockets, no SQL logging. */
public final class ObBridge {
  private static final Gson JSON = new GsonBuilder().serializeNulls().disableHtmlEscaping().create();
  private static final int FRAME = 2 * 1024 * 1024;
  private static final int MAX_SLOTS = 8;
  private static final Map<String, Session> sessions = new ConcurrentHashMap<>();
  // One quota covers both live sessions and pending opens; driver calls always run outside this lock.
  private static final Object quotaLock = new Object();
  private static int reservedSlots;
  private static class Opening {
    volatile boolean cancelled;
    volatile String session;
    boolean reserved;
    final CountDownLatch done = new CountDownLatch(1);
  }
  private static final Map<String,Opening> openings = new ConcurrentHashMap<>();
  private static final AtomicLong ids = new AtomicLong();
  private static final ExecutorService jobs = new ThreadPoolExecutor(4, 8, 30, TimeUnit.SECONDS,
      new ArrayBlockingQueue<Runnable>(32), new ThreadPoolExecutor.AbortPolicy());
  private static final ExecutorService controls = Executors.newFixedThreadPool(2);
  private static class BridgeException extends SQLException {
    BridgeException(String message) { super(message); }
    BridgeException(String message,String state) { super(message,state); }
  }
  private static class Session {
    final String id;
    final Connection connection;
    final Object lock = new Object();
    volatile Statement active;
    volatile ResultSet cursor;
    volatile boolean cancelled;
    volatile boolean exhausted;
    boolean manual;
    Session(String id, Connection c) { this.id=id; connection = c; }
    void clear() throws SQLException {
      ResultSet r = cursor; cursor = null;
      Statement s = active; active = null;
      try { if (r != null) r.close(); } finally { if (s != null) s.close(); }
    }
  }
  static JsonObject object(Object... pairs) {
    JsonObject o = new JsonObject();
    for (int i=0; i<pairs.length; i+=2) o.add((String)pairs[i], JSON.toJsonTree(pairs[i+1]));
    return o;
  }
  static String str(JsonObject o, String key) { return o.has(key) && !o.get(key).isJsonNull() ? o.get(key).getAsString() : ""; }
  static int integer(JsonObject o, String key, int fallback) { return o.has(key) ? o.get(key).getAsInt() : fallback; }
  static synchronized void send(JsonObject o) throws IOException {
    byte[] bytes = (JSON.toJson(o) + "\n").getBytes(StandardCharsets.UTF_8);
    if (bytes.length > FRAME) throw new IOException("Bridge response exceeded frame limit");
    System.out.write(bytes); System.out.flush();
  }
  static Session session(JsonObject q) throws SQLException {
    Session s = sessions.get(str(q, "session"));
    if (s == null) throw new BridgeException("Session closed", "08003");
    return s;
  }
  static boolean close(Session s) throws SQLException {
    synchronized(quotaLock) {
      if (!sessions.remove(s.id,s)) return false;
      reservedSlots--;
    }
    s.cancelled = true;
    try { Statement a = s.active; if (a != null) a.cancel(); }
    finally { try { s.connection.close(); } finally { synchronized(s.lock) { s.clear(); } } }
    return true;
  }
  static void releaseOpening(Opening opening) {
    synchronized(quotaLock) {
      if (opening.reserved) { opening.reserved=false; reservedSlots--; }
    }
  }
  static JsonObject dispatch(JsonObject q) throws Exception {
    String op = str(q,"op");
    if (op.equals("hello")) return object("version",2,"driver","2.4.11","java",System.getProperty("java.version"));
    if(op.equals("open-cancel") || op.equals("open-accept")) {
      Opening opening=openings.get(str(q,"openId"));
      if(opening==null)return object("closed",true);
      synchronized(opening) {
        if(op.equals("open-accept")) { if(opening.cancelled)throw new BridgeException("Opening cancelled","08003"); openings.remove(str(q,"openId"),opening);return object("accepted",true); }
        opening.cancelled=true;
      }
      if(!opening.done.await(10,TimeUnit.SECONDS))throw new BridgeException("Opening cleanup timed out","08006");
      if(opening.session!=null) {
        Session candidate=sessions.get(opening.session);
        if(candidate!=null) { close(candidate);sessions.remove(opening.session,candidate); }
      }
      openings.remove(str(q,"openId"),opening);
      return object("closed",true);
    }
    if (op.equals("open")) {
      Opening opening=openings.get(str(q,"openId"));
      if(opening==null)throw new BridgeException("Missing opening identity");
      try {
      if(opening.cancelled)throw new BridgeException("Opening cancelled","08003");
      synchronized(quotaLock) {
        if(!opening.reserved)throw new BridgeException("Session quota exceeded");
      }
      String url = str(q,"url");
      if (!url.startsWith("jdbc:oceanbase://")) throw new BridgeException("Invalid database URL");
      Properties props = new Properties();
      props.setProperty("user",str(q,"user")); props.setProperty("password",str(q,"password"));
      props.setProperty("connectTimeout","8000");
      props.setProperty("socketTimeout",q.has("manual") && q.get("manual").getAsBoolean() ? "0" : "30000");
      props.setProperty("useUnicode","true"); props.setProperty("characterEncoding","UTF-8");
      props.setProperty("useServerPrepStmts","true"); props.setProperty("useCursorFetch","true");
      Connection c = DriverManager.getConnection(url,props);
      try {
        String version=c.getMetaData().getDatabaseProductVersion();
        String id = Long.toString(ids.incrementAndGet());
        synchronized(quotaLock) {
          if(opening.cancelled)throw new BridgeException("Opening cancelled","08003");
          sessions.put(id,new Session(id,c));opening.session=id;
          // The pending reservation becomes the registered session's reservation.
          opening.reserved=false;
        }
        return object("session",id,"serverVersion",version);
      } catch(Exception failure) {
        try { c.close(); } catch(Exception cleanup) { Runtime.getRuntime().halt(1); }
        throw failure;
      }
      } finally { releaseOpening(opening); opening.done.countDown(); }
    }
    Session s=sessions.get(str(q,"session"));
    if (op.equals("close")) {
      if(s!=null)close(s);
      return object("closed",true);
    }
    if(s==null)throw new BridgeException("Session closed","08003");
    if (op.equals("cancel")) {
      s.cancelled = true;
      Statement active = s.active;
      if (active != null) active.cancel();
      return object("closed",false);
    }
    synchronized(s.lock) {
      if (s.cancelled || s.connection.isClosed()) throw new BridgeException("Session cancelled or closed", "08003");
      if (op.equals("commit")) { s.connection.commit(); return object("committed",true); }
      if (op.equals("rollback")) { s.connection.rollback(); return object("rolledBack",true); }
      if (op.equals("autoCommit")) { s.connection.setAutoCommit(q.get("value").getAsBoolean()); return object("ok",true); }
      if (op.equals("finish")) { s.clear(); return object("ok",true); }
      if (op.equals("execute")) {
        s.clear(); s.exhausted = false;
        String sql = str(q,"sql");
        s.manual = q.has("manual") && q.get("manual").getAsBoolean();
        if (sql.isEmpty() || !s.manual && sql.getBytes(StandardCharsets.UTF_8).length > 32768) throw new BridgeException("Invalid statement size");
        JsonArray values = q.has("params") ? q.getAsJsonArray("params") : new JsonArray();
        // OB 3.2 patch levels do not all support SHOW in the server prepare protocol.
        Statement p = values.size()==0 ? s.connection.createStatement() : s.connection.prepareStatement(sql);
        s.active = p;
        p.setQueryTimeout(Math.max(0,integer(q,"timeout",25)));
        p.setFetchSize(50);
        p.setMaxRows(s.manual ? 0 : 501);
        if (!s.manual && values.size() > 1000) throw new BridgeException("Too many parameters");
        for (int i=0;i<values.size();i++) {
          JsonElement v = values.get(i);
          if (v.isJsonNull()) ((PreparedStatement)p).setNull(i+1,Types.VARCHAR); else ((PreparedStatement)p).setString(i+1,v.getAsString());
        }
        if (s.cancelled) throw new BridgeException("Session cancelled", "08003");
        boolean hasResult = values.size()==0 ? p.execute(sql) : ((PreparedStatement)p).execute();
        if (!hasResult) { int count = p.getUpdateCount(); s.clear(); return object("affectedRows",count); }
        s.cursor = p.getResultSet();
        ResultSetMetaData meta = s.cursor.getMetaData();
        int count = meta.getColumnCount();
        if (!s.manual && count > 500) throw new BridgeException("Result has too many columns");
        List<JsonObject> columnMeta = new ArrayList<>();
        List<String> names = new ArrayList<>(); List<Integer> binary = new ArrayList<>();
        for (int i=1;i<=count;i++) {
          names.add(meta.getColumnLabel(i));
          int t = meta.getColumnType(i);
          columnMeta.add(object("jdbcType",t,"typeName",meta.getColumnTypeName(i),"precision",meta.getPrecision(i),"scale",meta.getScale(i)));
          if (t==Types.BLOB || t==Types.SQLXML || t==Types.ARRAY || t==Types.STRUCT) throw new BridgeException("LOB and complex results are not supported; select ordinary columns");
          if (t==Types.BINARY || t==Types.VARBINARY || t==Types.LONGVARBINARY) binary.add(i-1);
        }
        return object("columns",names,"binaryColumns",binary,"columnMeta",columnMeta);
      }
      if (op.equals("fetch")) {
        if (s.cursor == null) throw new BridgeException("Result cursor closed");
        int limit = Math.max(1,Math.min(50,integer(q,"count",50)));
        int columns = s.cursor.getMetaData().getColumnCount();
        List<List<String>> rows = new ArrayList<>(); int bytes=0;
        while (!s.exhausted && rows.size()<limit) {
          if (s.cancelled) throw new BridgeException("Session cancelled", "08003");
          if (!s.cursor.next()) { s.exhausted=true; break; }
          List<String> row = new ArrayList<>();
          for (int i=1;i<=columns;i++) {
            int type = s.cursor.getMetaData().getColumnType(i);
            if (type==Types.BINARY || type==Types.VARBINARY || type==Types.LONGVARBINARY) {
              byte[] b=s.cursor.getBytes(i); row.add(b==null?null:Base64.getEncoder().encodeToString(b));
            } else {
              // NUMBER never passes through double; Oracle session formats preserve fractional seconds.
              String value = s.cursor.getString(i);
              if ((!s.manual || type==Types.CLOB || type==Types.NCLOB) && value != null && value.length()>1024*1024) throw new BridgeException("Cell exceeds result limit");
              row.add(value);
            }
          }
          bytes += JSON.toJson(row).getBytes(StandardCharsets.UTF_8).length;
          if (!s.manual && bytes>1024*1024) throw new BridgeException("Fetch exceeds result limit; select fewer columns");
          rows.add(row);
          if (bytes>128*1024) break;
        }
        return object("rows",rows,"done",s.exhausted);
      }
      throw new BridgeException("Unknown bridge operation");
    }
  }
  static void reply(JsonObject q) {
    String id = str(q,"id");
    try { send(object("v",2,"id",id,"result",dispatch(q))); }
    catch (Throwable error) {
      Session s=sessions.get(str(q,"session"));
      if (s!=null && str(q,"op").equals("execute")) { try { synchronized(s.lock) { s.clear(); } } catch(Exception ignored) {} }
      SQLException sql = error instanceof SQLException ? (SQLException)error : null;
      String state=sql==null?"":sql.getSQLState(); int code=sql==null?0:sql.getErrorCode();
      // Never relay vendor messages which may include SQL, bind values or credentials.
      String message = error instanceof BridgeException ? error.getMessage() : sql==null?"JDBC bridge operation failed":code==0?"JDBC operation failed":"Database rejected operation ("+code+")";
      try { send(object("v",2,"id",id,"error",object("message",message,"sqlState",state,"vendorCode",code))); }
      catch(IOException broken) { Runtime.getRuntime().halt(1); }
    }
  }
  public static void main(String[] args) throws Exception {
    if (args.length>0) { System.err.println("No command line configuration accepted"); return; }
    Class.forName("com.oceanbase.jdbc.Driver");
    ByteArrayOutputStream line = new ByteArrayOutputStream();
    try {
      int b;
      while ((b=System.in.read())!=-1) {
        if (b!='\n') { if(line.size()>=FRAME) throw new IOException("Frame exceeded"); line.write(b); continue; }
        JsonObject q=JsonParser.parseString(new String(line.toByteArray(),StandardCharsets.UTF_8)).getAsJsonObject(); line.reset();
        if (integer(q,"v",0)!=2 || str(q,"id").isEmpty()) throw new IOException("Invalid protocol");
        if(str(q,"op").equals("open")) {
          synchronized(quotaLock) {
            Opening opening=new Opening();
            opening.reserved=reservedSlots<MAX_SLOTS;
            if(opening.reserved)reservedSlots++;
            if(openings.putIfAbsent(str(q,"openId"),opening)!=null) {
              if(opening.reserved)reservedSlots--;
              throw new IOException("Duplicate opening identity");
            }
          }
        }
        ExecutorService executor = Arrays.asList("cancel","close","open-cancel","open-accept").contains(str(q,"op")) ? controls : jobs;
        executor.execute(() -> reply(q));
      }
    } finally {
      // EOF must also terminate a JDBC call stuck in a driver/native socket operation.
      Thread watchdog = new Thread(() -> { try { Thread.sleep(2000); } catch(InterruptedException ignored) {} Runtime.getRuntime().halt(1); });
      watchdog.setDaemon(true); watchdog.start();
      jobs.shutdownNow(); controls.shutdownNow();
      for(Session s:sessions.values()) { try { close(s); } catch(Exception ignored) {} }
      System.exit(0);
    }
  }
}
