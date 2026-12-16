using System;using System.Collections.Generic;using System.Drawing;
namespace Siemens.Engineering.HmiUnified {
public class HmiSoftware {public Screens Screens=new Screens();public object[] TagTables=new object[]{new TagTable()};}
public class Screens:List<Screen> {public Screens(){Add(new Screen{Name="Existing"});}public Screen Find(string n){return Find(x=>x.Name==n);}public Screen Create(string n){var s=new Screen{Name=n};Add(s);return s;}}
public class Screen {public string Name;public Items ScreenItems=new Items();Dictionary<string,object>a=new Dictionary<string,object>{{"Width",(uint)800},{"Height",(uint)480},{"BackColor",Color.White}};public object GetAttribute(string n){return a[n];}public void SetAttribute(string n,object v){a[n]=v;}}
public class Items:List<HmiRectangle> {public HmiRectangle Find(string n){return Find(x=>x.Name==n);}public T Create<T>(string n) where T:HmiRectangle,new(){var x=new T{Name=n};Add(x);return x;}}
public class HmiRectangle {public string Name;public Dynamizations Dynamizations=new Dynamizations();protected Dictionary<string,object>a=new Dictionary<string,object>{{"Left",(uint)0},{"Top",(uint)0},{"Width",(uint)100},{"Height",(uint)50},{"BackColor",Color.White},{"BorderColor",Color.Black}};public object GetAttribute(string n){return a[n];}public void SetAttribute(string n,object v){a[n]=v;}}
public enum HmiIOFieldType {Output,InputOutput}
public class HmiIOField:HmiRectangle {public HmiIOField(){a["IOFieldType"]=HmiIOFieldType.Output;}}
public class HmiButton:HmiRectangle {public Handlers EventHandlers=new Handlers();}
public enum EventType {Tapped}
public class Script {public string ScriptCode;}
public class Handler {public EventType EventType=EventType.Tapped;public Script Script=new Script();}
public class Handlers:System.Collections.IEnumerable {Handler h;public System.Collections.IEnumerator GetEnumerator(){return (h==null?new Handler[0]:new Handler[]{h}).GetEnumerator();}public Handler Find(EventType t){return h;}public Handler Create(EventType t){return h=new Handler();}}
public class TagDynamization {public string Tag;public bool ReadOnly,UseIndirectAddressing;public string DynamizationType="Tag",DataType="Real";}
public class Dynamizations {Dictionary<string,TagDynamization>d=new Dictionary<string,TagDynamization>();public TagDynamization Find(string n){TagDynamization v;return d.TryGetValue(n,out v)?v:null;}public T Create<T>(string n) where T:TagDynamization,new(){var v=new T();d[n]=v;return v;}}
public class Tag {public string Name,DataType;public Tag(string n,string t){Name=n;DataType=t;}}
public class TagTable {public Tag[] Tags=new Tag[]{new Tag("Temperature","Real"),new Tag("PumpOn","Bool")};}
}
