using System;using System.Collections.Generic;using System.Reflection;
[assembly:AssemblyVersion("21.0.0.0")]
namespace Siemens.Engineering {
public interface IEngineeringServiceProvider {T GetService<T>() where T:class;}
public class TiaPortal:IDisposable {public object[] Projects=new object[]{new Project()};public static object[] GetProcesses(){return new object[]{new Process()};}public Access ExclusiveAccess(string n){return new Access();}public void Dispose(){}}
public class Process {public int Id {get{return int.Parse(Environment.GetEnvironmentVariable("HMI_FIXTURE_PID"));}}public string ProjectPath="fixture.ap21";public string Mode="WithUserInterface";public TiaPortal Attach(){return new TiaPortal();}}
public class Project {public string Name="Fixture",Path="fixture.ap21";public object[] Devices=new object[]{new Device()};public object[] DeviceGroups=new object[0];public object UngroupedDevicesGroup;}
public class Device {public string Name="Panel";public object[] DeviceItems=new object[]{new Item()};}
public class Item:IEngineeringServiceProvider {public string Name="Unified";public object[] DeviceItems=new object[0];public T GetService<T>() where T:class{return new HW.Features.SoftwareContainer() as T;}}
public class Access:IDisposable {public Tx Transaction(object p,string n){return new Tx();}public void Dispose(){}}
public class Tx:IDisposable {bool c;public void CommitOnDispose(){c=true;}public void Dispose(){System.IO.File.AppendAllText(Environment.GetEnvironmentVariable("HMI_FIXTURE_LOG"),c?"commit\n":"rollback\n");}}
}
namespace Siemens.Engineering.HW.Features {public class SoftwareContainer {public object Software=Activator.CreateInstance(Type.GetType("Siemens.Engineering.HmiUnified.HmiSoftware, Siemens.Engineering.WinCCUnified",true));}}
