package local.dsh;

import java.lang.reflect.*;
import java.sql.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.logging.Logger;

/** Test-only JDBC implementation. Never packaged in the bridge JAR. */
public final class FixtureMain implements Driver {
  public static void main(String[] args) throws Exception {
    Class.forName("com.oceanbase.jdbc.Driver");
    Enumeration<Driver> drivers=DriverManager.getDrivers();
    while(drivers.hasMoreElements())DriverManager.deregisterDriver(drivers.nextElement());
    DriverManager.registerDriver(new FixtureMain());
    ObBridge.main(new String[0]);
  }
  interface Call { Object call(String name,Object[] args) throws Throwable; }
  static Object proxy(Class<?> type,Call call) {
    return Proxy.newProxyInstance(FixtureMain.class.getClassLoader(),new Class<?>[]{type},(p,m,a)->{
      Object r=call.call(m.getName(),a==null?new Object[0]:a);
      if(r==null && m.getReturnType().isPrimitive()) {
        if(m.getReturnType()==boolean.class)return false;
        if(m.getReturnType()==int.class)return 0;
        if(m.getReturnType()==long.class)return 0L;
      }
      return r;
    });
  }
  static final class State { boolean closed=false, auto=true, commitLost=false; String fail="", value="中文",pending=null; }
  public Connection connect(String url,Properties properties) throws SQLException {
    if(!acceptsURL(url))return null;
    if(properties.getProperty("user","").startsWith("BAD@"))throw new SQLException("secret credential must not be returned", "28000",1017);
    if(properties.getProperty("user","").startsWith("SLOW@"))try{Thread.sleep(300);}catch(InterruptedException e){Thread.currentThread().interrupt();}
    State state=new State();state.fail=properties.getProperty("user","").split("@")[0].replace("FAIL_","");
    if(state.fail.equals("LOGIN"))throw new SQLException("secret", "42000",900);
    return (Connection)proxy(Connection.class,(name,a)->{
      switch(name) {
        case "close": state.closed=true;return null;
        case "isClosed": return state.closed;
        case "isValid":return !state.closed;
        case "getAutoCommit":return state.auto;
        case "setAutoCommit":state.auto=(Boolean)a[0];return null;
        case "rollback":state.pending=null;return null;
        case "commit":if(state.pending!=null)state.value=state.pending;state.pending=null;if(state.commitLost){state.closed=true;throw new SQLException("receipt lost", "08006");}return null;
        case "getMetaData":if(properties.getProperty("user","").startsWith("METAFAIL@"))throw new SQLException("metadata failed","08006");return proxy(DatabaseMetaData.class,(n,b)->n.equals("getDatabaseProductVersion")?"3.2.3.3-fixture":null);
        case "prepareStatement":if(state.closed)throw new SQLException("closed", "08003");return statement((String)a[0],state);
        case "createStatement":return statement(null,state);
        default:return null;
      }
    });
  }
  static PreparedStatement statement(String text,State state) {
    final String[] current={text};
    final List<String> binds=new ArrayList<>();
    final AtomicBoolean cancel=new AtomicBoolean();
    final Object[] result={null};
    return (PreparedStatement)proxy(PreparedStatement.class,(name,a)->{
      if(name.equals("setString")||name.equals("setNull")){int i=(Integer)a[0];while(binds.size()<i)binds.add(null);binds.set(i-1,name.equals("setNull")?null:(String)a[1]);return null;}
      if(name.equals("cancel")||name.equals("close")){cancel.set(true);return null;}
      if(name.equals("getUpdateCount"))return current[0].toUpperCase().startsWith("UPDATE")?1:0;
      if(name.equals("getResultSet"))return result[0];
      if(!name.equals("execute"))return null;
      if(a.length>0)current[0]=(String)a[0];
      String sql=current[0].toUpperCase();
      if(sql.startsWith("ALTER SESSION SET NLS_") && sql.contains(" NLS_" ) && sql.indexOf(" NLS_",sql.indexOf(" NLS_")+1)>0)throw new SQLException("combined NLS", "42000",900);
      if(sql.contains("ERROR_ON_OVERLAP_TIME")||sql.contains("NLS_CALENDAR"))throw new SQLException("Oracle-only", "42000",900);
      if(!state.fail.equals("APP") && !state.fail.isEmpty() && sql.contains(state.fail))throw new SQLException("secret", "42000",900);
      if(sql.contains("FIXTURE_BLOCK")){while(!cancel.get()&&!state.closed)Thread.sleep(10);throw new SQLException("cancelled", "57014",1013);}
      if(sql.contains("FIXTURE_REJECT"))throw new SQLException("sensitive SQL and bind value", "23000",1);
      if(sql.startsWith("UPDATE")){state.commitLost=sql.contains("COMMIT_LOST")||binds.contains("COMMIT_LOST");state.pending=binds.isEmpty()?"updated":binds.get(0);if(state.auto){state.value=state.pending;state.pending=null;}if(sql.contains("FIXTURE_UNKNOWN"))throw new SQLException("receipt lost", "08006");return false;}
      if(!sql.startsWith("SELECT")&&!sql.startsWith("SHOW")&&!sql.startsWith("EXPLAIN")&&!sql.startsWith("DESC"))return false;
      String[] names={"VALUE"};int[] types={Types.VARCHAR};List<Object[]> rows=new ArrayList<>();
      if(sql.contains("SYS_CONTEXT")){rows.add(new Object[]{"APP"});}
      else if(sql.startsWith("SHOW CREATE TABLE")){names=new String[]{"TABLE","CREATE TABLE"};types=new int[]{Types.VARCHAR,Types.CLOB};rows.add(new Object[]{"OB_FIXTURE","CREATE TABLE \"OB_FIXTURE\" (\"ID\" NUMBER, \"NAME\" VARCHAR2(200))"});}
      else if(sql.startsWith("SHOW")){names=new String[]{"Variable_name","Value"};types=new int[]{Types.VARCHAR,Types.VARCHAR};rows.add(new Object[]{"ob_compatibility_mode","ORACLE"});}
      else if(sql.startsWith("DESC")){names=new String[]{"FIELD","TYPE","NULL","KEY","DEFAULT","EXTRA"};types=chars(6);rows.add(new Object[]{"ID","NUMBER(38)","N","PRI",null,""});rows.add(new Object[]{"NAME","VARCHAR2(200)","Y","",null,""});}
      else if(sql.contains("DBMS_METADATA.GET_DDL")){names=new String[]{"DDL"};types=new int[]{Types.CLOB};rows.add(new Object[]{"CREATE TABLE \"OB_FIXTURE\" (\"ID\" NUMBER, \"NAME\" VARCHAR2(200))"});}
      else if(sql.contains("USER_TAB_COLS C")){names=new String[]{"NAME","TYPE","NULLABLE","DEFAULTVALUE","COMMENT","VIRTUAL_COLUMN","HIDDEN_COLUMN","PRECISION","SCALE","LENGTH"};types=chars(10);rows.add(new Object[]{"ID","NUMBER","N",null,"","NO","NO","38","0",null});rows.add(new Object[]{"NAME","VARCHAR2","Y",null,"","NO","NO",null,null,"200"});}
      else if(sql.contains("ALL_TAB_COLS")||sql.contains("USER_TAB_COLS")){names=new String[]{"COLUMN_NAME","VIRTUAL_COLUMN","HIDDEN_COLUMN"};types=chars(3);rows.add(new Object[]{"ID","NO","NO"});rows.add(new Object[]{"NAME","NO","NO"});}
      else if(sql.contains("ALL_TAB_COLUMNS")||sql.contains("USER_TAB_COLUMNS")){names=new String[]{"NAME","TYPE","NULLABLE","DEFAULTVALUE","COMMENT","EXTRA","PRECISION","SCALE","LENGTH"};types=chars(9);rows.add(new Object[]{"ID","NUMBER","N",null,"","unverified","38","0",null});rows.add(new Object[]{"NAME","VARCHAR2","Y",null,"","unverified",null,null,"200"});}
      else if(sql.contains("ALL_INDEXES")||sql.contains("USER_INDEXES")){names=new String[]{"INDEX_NAME","UNIQUENESS","INDEX_TYPE","COLUMN_NAME","COLUMN_POSITION"};types=chars(5);rows.add(new Object[]{"PK_OB_FIXTURE","UNIQUE","NORMAL","ID","1"});}
      else if(sql.contains("ALL_CONSTRAINTS")||sql.contains("USER_CONSTRAINTS")){names=new String[]{"CONSTRAINT_NAME","CONSTRAINT_TYPE","STATUS","COLUMN_NAME","POSITION"};types=chars(5);rows.add(new Object[]{"PK_OB_FIXTURE","P","ENABLED","ID","1"});}
      else if(sql.contains("FROM ALL_USERS")&&sql.contains("EXISTS")){names=new String[]{"NAME"};types=chars(1);rows.add(new Object[]{"APP"});}
      else if(sql.contains("ALL_OBJECTS")){
        if(sql.contains("OBJECT_TYPE FROM")){names=new String[]{"OBJECT_TYPE"};rows.add(new Object[]{"TABLE"});}
        else if(sql.contains("GROUP BY OWNER")){names=new String[]{"NAME","TABLES","VIEWS"};types=chars(3);rows.add(new Object[]{"APP","1","0"});}
        else {names=new String[]{"NAME","KIND","COMMENT"};types=chars(3);rows.add(new Object[]{"OB_FIXTURE","TABLE","测试表"});}
      }
      else if(sql.contains("FIXTURE_TYPES")){names=new String[]{"BIG","STAMP","RAW","EMPTY","NULL_VALUE"};types=new int[]{Types.NUMERIC,Types.TIMESTAMP,Types.VARBINARY,Types.VARCHAR,Types.VARCHAR};rows.add(new Object[]{"90071992547409931234567890123456789012","2026-10-26 12:34:56.123456789",new byte[]{0,1,(byte)255},"",null});}
      else if(sql.contains("FIXTURE_BINDS")){names=new String[binds.size()];types=chars(binds.size());for(int i=0;i<names.length;i++)names[i]="B"+i;rows.add(binds.toArray());}
      else if(sql.contains("FIXTURE_ROWS")){for(int i=0;i<130;i++)rows.add(new Object[]{String.valueOf(i)});}
      else if(sql.contains("FIXTURE_LOB")){types=new int[]{Types.CLOB};rows.add(new Object[]{"lob"});}
      else if(sql.contains("FIXTURE_LARGE")){char[] chars=new char[1100000];Arrays.fill(chars,'x');rows.add(new Object[]{new String(chars)});}
      else if(sql.startsWith("EXPLAIN")){names=new String[]{"PLAN"};rows.add(new Object[]{"TABLE SCAN"});}
      else {names=new String[]{"ID","NAME"};types=chars(2);rows.add(new Object[]{"9007199254740993123",state.pending==null?state.value:state.pending});}
      result[0]=result(names,types,rows);return true;
    });
  }
  static int[] chars(int count){int[] result=new int[count];Arrays.fill(result,Types.VARCHAR);return result;}
  static ResultSet result(String[] names,int[] types,List<Object[]> rows){
    final int[] cursor={-1};
    ResultSetMetaData meta=(ResultSetMetaData)proxy(ResultSetMetaData.class,(n,a)->{
      if(n.equals("getColumnCount"))return names.length;
      if(n.equals("getColumnLabel"))return names[(Integer)a[0]-1];
      if(n.equals("getColumnType"))return types[(Integer)a[0]-1];return null;
    });
    return (ResultSet)proxy(ResultSet.class,(n,a)->{
      if(n.equals("next"))return ++cursor[0]<rows.size();
      if(n.equals("getMetaData"))return meta;
      if(n.equals("getString")||n.equals("getBytes"))return rows.get(cursor[0])[(Integer)a[0]-1];return null;
    });
  }
  public boolean acceptsURL(String url){return url.startsWith("jdbc:oceanbase://");}
  public DriverPropertyInfo[] getPropertyInfo(String url,Properties p){return new DriverPropertyInfo[0];}
  public int getMajorVersion(){return 1;}public int getMinorVersion(){return 0;}public boolean jdbcCompliant(){return false;}
  public Logger getParentLogger(){return Logger.getGlobal();}
}
