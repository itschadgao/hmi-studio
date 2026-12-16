param([string]$AssemblyPath,[string]$Operation='instances',[int]$ProcessId=0,[string]$RequestPath='')
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'unified-interactions.ps1')
. (Join-Path $PSScriptRoot 'unified-configured-text.ps1')
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
function ApiTypeName($object) {
 $t=$object.GetType()
 while($t) {
  if($t.Name -in @('HmiTextBox','HmiRectangle','HmiLine','HmiButton','HmiIOField')) { return $t.Name }
  $t=$t.BaseType
 }
 return $object.GetType().Name
}
function Canonical($value) {
 if($null -eq $value) {return 'null'}
 if($value -is [System.Collections.IDictionary]) {
  return '{'+((@($value.Keys | Sort-Object) | ForEach-Object {($_ | ConvertTo-Json -Compress)+':'+(Canonical $value[$_])}) -join ',')+'}'
 }
 if($value -is [System.Management.Automation.PSCustomObject]) {
  return '{'+((@($value.PSObject.Properties.Name | Sort-Object) | ForEach-Object {($_ | ConvertTo-Json -Compress)+':'+(Canonical $value.$_)}) -join ',')+'}'
 }
 if($value -is [System.Collections.IEnumerable] -and $value -isnot [string]) {return '['+((@($value | ForEach-Object {Canonical $_})) -join ',')+']'}
 return ($value | ConvertTo-Json -Compress)
}
function InstanceKey($idValue) {
 $started=(Get-Process -Id $idValue -ErrorAction Stop).StartTime.ToUniversalTime().Ticks
 return ("{0}-{1}" -f $idValue,$started)
}
function ScriptFingerprint([string]$code) {
 $sha=[Security.Cryptography.SHA256]::Create()
 try {return [Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($code)))}
 finally {$sha.Dispose()}
}
function Snapshot($screen) {
 $items=@(foreach($item in $screen.ScreenItems) {
  $attrs=[ordered]@{}
  foreach($name in @('Left','Top','Width','Height')) {try {$attrs[$name]=$item.GetAttribute($name)} catch {}}
  foreach($name in @('BackColor','BorderColor','ForeColor','LineColor','ForegroundColor')) {try {$attrs[$name]='#'+$item.GetAttribute($name).ToArgb().ToString('X8').Substring(2)} catch {}}
  try {if ($null -ne $item.Text) {$attrs['Text']=@($item.Text.Items | ForEach-Object {[ordered]@{Language=[string]$_.Language;Text=[string]$_.Text}})}} catch {}
  $record=[ordered]@{name=$item.Name;type=(ApiTypeName $item);attributes=$attrs}
  if($record.type -ceq 'HmiButton') {
   foreach($handler in $item.EventHandlers) {
    if([string]$handler.EventType -ceq 'Tapped') {$record.buttonScript=ScriptFingerprint ([string]$handler.Script.ScriptCode)}
   }
  }
  if($record.type -ceq 'HmiRectangle' -and $null -ne $item.Dynamizations) {
   $dyn=$item.Dynamizations.Find('Visible')
   if($dyn -and [string]$dyn.DynamizationType -eq 'Tag' -and !$dyn.UseIndirectAddressing) {$record.binding=@{property='Visible';tag=[string]$dyn.Tag;readOnly=[bool]$dyn.ReadOnly}}
  }
  if((ApiTypeName $item) -ceq 'HmiIOField') {
   $record.ioFieldType=[string]$item.GetAttribute('IOFieldType')
   $dyn=$item.Dynamizations.Find('ProcessValue')
   if($dyn -and [string]$dyn.DynamizationType -eq 'Tag' -and !$dyn.UseIndirectAddressing) {$record.binding=@{tag=[string]$dyn.Tag;readOnly=[bool]$dyn.ReadOnly;dataType=[string]$dyn.DataType}}
  }
  $record
 })
 [ordered]@{name=$screen.Name;width=$screen.GetAttribute('Width');height=$screen.GetAttribute('Height');background=('#'+$screen.GetAttribute('BackColor').ToArgb().ToString('X8').Substring(2));items=$items}
}
function Walk($items,$prefix,$project) {
 foreach($item in $items) {
  $path="$prefix/$($item.Name)"
  $method=@($item.GetType().GetInterface('Siemens.Engineering.IEngineeringServiceProvider').GetMethods() | Where-Object {$_.Name -eq 'GetService' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 0})[0]
  if($method) {
   $provider=$method.MakeGenericMethod(@($script:providerType)).Invoke($item,@())
   if($provider -and $provider.Software -and $script:unifiedType.IsInstanceOfType($provider.Software)) {
    $script:found.Add(@{project=$project.Name;projectPath=[string]$project.Path;name=$path;software=$provider.Software})
   }
  }
  if($item.DeviceItems) {Walk $item.DeviceItems $path $project}
 }
}
function WalkGroup($group,$prefix,$project) {
 foreach($device in $group.Devices) {Walk $device.DeviceItems ($prefix+$device.Name) $project}
 foreach($child in $group.Groups) {WalkGroup $child ($prefix+$child.Name+'/') $project}
}
try {
 if (!(Test-Path -LiteralPath $AssemblyPath)) {throw 'TIA Portal V21 Openness assembly missing'}
 Add-Type -AssemblyName System.Drawing
 $assembly=[Reflection.Assembly]::LoadFrom($AssemblyPath)
 if($assembly.GetName().Name -ne 'Siemens.Engineering.Base' -or $assembly.GetName().Version.Major -ne 21) {throw 'Only the V21 Openness Base assembly is supported'}
 $unified=[Reflection.Assembly]::LoadFrom((Join-Path (Split-Path -Parent $AssemblyPath) 'Siemens.Engineering.WinCCUnified.dll'))
 $script:unifiedType=$unified.GetType('Siemens.Engineering.HmiUnified.HmiSoftware',$true)
 $portalType=$assembly.GetType('Siemens.Engineering.TiaPortal',$true)
 $processes=$portalType.GetMethod('GetProcesses').Invoke($null,@())
 if($Operation -eq 'instances') {
  @{instances=@($processes | ForEach-Object {@{id=$_.Id;instanceKey=(InstanceKey $_.Id);projectPath=[string]$_.ProjectPath;mode=[string]$_.Mode}})} | ConvertTo-Json -Depth 24 -Compress
  exit 0
 }
 $process=@($processes | Where-Object Id -eq $ProcessId)
 if($process.Count -ne 1) {throw 'Selected running TIA instance no longer exists'}
 if($Operation -in @('read','apply')) {
  $request=Get-Content -LiteralPath $RequestPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if((InstanceKey $ProcessId) -cne [string]$request.instanceKey) {throw 'TIA instance restarted; select the engineering target again'}
 }
 $portal=$process[0].Attach()
 try {
  $script:providerType=$assembly.GetType('Siemens.Engineering.HW.Features.SoftwareContainer',$true)
  $script:found=[System.Collections.Generic.List[object]]::new()
  foreach($project in $portal.Projects) {
   foreach($device in $project.Devices) {Walk $device.DeviceItems $device.Name $project}
   foreach($group in $project.DeviceGroups) {WalkGroup $group ($group.Name+'/') $project}
   if($project.UngroupedDevicesGroup) {WalkGroup $project.UngroupedDevicesGroup 'Ungrouped/' $project}
  }
  if($Operation -eq 'targets') {
   $projects=@(foreach($project in $portal.Projects) {
    @{name=$project.Name;path=[string]$project.Path;devices=@(foreach($target in $script:found | Where-Object project -eq $project.Name) {
     @{name=$target.name;screens=@(foreach($screen in $target.software.Screens) {[ordered]@{name=$screen.Name;width=$screen.GetAttribute('Width');height=$screen.GetAttribute('Height')}})}
    })}
   })
   @{projects=$projects;screenDiscoverySupported=$true;runtimeValidated=$false} | ConvertTo-Json -Depth 24 -Compress
  } else {
   $selected=@($script:found | Where-Object {$_.project -ceq $request.tiaProject -and $_.projectPath -eq $request.projectPath -and $_.name -ceq $request.device})
   if($selected.Count -ne 1) {throw 'Unified target no longer exists or is ambiguous'}
   $software=$selected[0].software
   $screen=$software.Screens.Find([string]$request.screen)
   if($Operation -eq 'read') {
    if(!$screen) {throw 'Screen no longer exists'}
    @{screen=(Snapshot $screen);runtimeValidated=$true} | ConvertTo-Json -Depth 24 -Compress
   } elseif($Operation -eq 'apply') {
    $ownerProject=@($portal.Projects | Where-Object { $_.Name -ceq $request.tiaProject -and [string]$_.Path -eq $request.projectPath })
    if ($ownerProject.Count -ne 1) {throw 'Engineering project is no longer open'}
    $exclusive=$portal.ExclusiveAccess('HMI Studio screen edit')
    try {
    $txn=$exclusive.Transaction($ownerProject[0],'HMI Studio screen edit')
    try {
    $screen=$software.Screens.Find([string]$request.screen)
    # Validate the whole operation before touching the engineering project.
    $allowed=@('HmiRectangle','HmiLine','HmiTextBox','HmiButton','HmiIOField')
    $names=@{}
    $eventHashes=@{}
    $configuredTags=@(foreach($table in $software.TagTables) {foreach($tag in $table.Tags) {$tag}})
    $configuredTagNames=@($configuredTags | ForEach-Object {[string]$_.Name})
    foreach($change in $request.changes) {
     Assert-UnifiedInteractionPayload $change
     if($names.ContainsKey([string]$change.name)) {throw 'Duplicate change name'}
     $names[[string]$change.name]=$true
     if($change.binding) {
      if(!$change.create) {throw 'Existing native tag bindings must be preserved'}
      if(@($configuredTagNames | Where-Object {$_ -ceq $change.binding.tag}).Count -ne 1) {throw 'HMI tag missing or ambiguous'}
      if($change.binding.property -ceq 'Visible') {
       $tag=@($configuredTags | Where-Object Name -CEQ $change.binding.tag)[0]
       if ($change.type -cne 'HmiRectangle' -or [string]$tag.DataType -notin @('Bool','Boolean')) {throw 'Status lamp requires an existing Boolean tag'}
      } else {
       if ($change.type -cne 'HmiIOField') {throw 'ProcessValue requires an IO field'}
       $enumTypes=@($unified.GetTypes() | Where-Object {$_.IsEnum -and $_.Name -ceq 'HmiIOFieldType'})
       if($enumTypes.Count -ne 1 -or ![Enum]::IsDefined($enumTypes[0],[string]$change.ioFieldType)) {throw 'IOFieldType unavailable'}
      }
     }
     if($change.buttonAction) {
      $action=$change.buttonAction
      if(!$change.create -or $change.type -cne 'HmiButton') {throw 'Native button events are created only on new buttons'}
      if($action.kind -ceq 'navigate') {
       if(!$action.window -or ($action.screen -cne $request.screen -and !$software.Screens.Find([string]$action.screen))) {throw 'Destination HMI screen or window path is missing'}
      } elseif ($action.kind -ceq 'set') {
       if(@($configuredTagNames | Where-Object {$_ -ceq $action.tag}).Count -ne 1) {throw 'Button HMI tag missing or ambiguous'}
      } else {throw 'Unsupported native button event'}
     }
     if($change.type -notin $allowed) {throw 'Unsupported native screen item type'}
     foreach($property in $change.attributes.PSObject.Properties) {if($property.Name -notin @('Left','Top','Width','Height','BackColor','BorderColor','ForeColor','LineColor','ForegroundColor','Text')) {throw 'Unverified property mapping'}}
    }
    if($screen) {
     if($request.create) {throw 'Screen already exists'}
     $current=Snapshot $screen
     if(!$request.expected -or (Canonical $current) -cne (Canonical $request.expected)) {throw 'Screen changed since last confirmed read'}
    } elseif(!$request.create) {throw 'Screen no longer exists'}
    foreach($change in $request.changes) {
     if([string]::IsNullOrWhiteSpace($change.name)) {throw 'Missing native item name'}
     if($screen) {
      $existing=$screen.ScreenItems.Find([string]$change.name)
      if($change.create -and $existing) {throw 'Native item name collision'}
      if(!$change.create -and (!$existing -or (ApiTypeName $existing) -cne $change.type)) {throw 'Native identity mismatch'}
     } elseif(!$change.create) {throw 'Missing item in new screen'}
     foreach($property in $change.attributes.PSObject.Properties) {
      if($property.Name -in @('Left','Top','Width','Height') -and ([double]$property.Value -lt 0 -or [double]$property.Value -gt 4096 -or [double]$property.Value -ne [math]::Floor([double]$property.Value))) {throw 'Invalid native geometry'}
      if($property.Name -like '*Color' -and [string]$property.Value -notmatch '^#[0-9a-fA-F]{6}$') {throw 'Invalid RGB color'}
     }
    }
    if(!$screen) {$screen=$software.Screens.Create([string]$request.screen);$screen.SetAttribute('Width',[uint32]$request.width);$screen.SetAttribute('Height',[uint32]$request.height)}
    if($request.background) {$screen.SetAttribute('BackColor',[System.Drawing.ColorTranslator]::FromHtml([string]$request.background))}
    foreach($change in $request.changes) {
     $item=$screen.ScreenItems.Find([string]$change.name)
     if($change.create) {
      if($item) {throw 'Native item name collision'}
      $type=@([AppDomain]::CurrentDomain.GetAssemblies() | ForEach-Object {try {$_.GetTypes()} catch {}} | Where-Object {$_.Name -ceq $change.type -and $_.Namespace -like 'Siemens.Engineering.HmiUnified*'})
      if($type.Count -ne 1) {throw 'Native item type unavailable'}
      $method=@($screen.ScreenItems.GetType().GetMethods() | Where-Object {$_.Name -eq 'Create' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1})[0]
      $item=$method.MakeGenericMethod(@($type[0])).Invoke($screen.ScreenItems,@([string]$change.name))
     }
     if(!$item -or (ApiTypeName $item) -cne $change.type) {throw 'Native item identity changed'}
     if($change.binding) {
      if ($change.ioFieldType) {$item.SetAttribute('IOFieldType',[Enum]::Parse($enumTypes[0],[string]$change.ioFieldType))}
      Set-UnifiedTagBinding $item $change.binding $configuredTagNames
      if($change.ioFieldType -and [string]$item.GetAttribute('IOFieldType') -cne $change.ioFieldType) {throw 'IOFieldType readback mismatch'}
     }
     if($change.buttonAction) {
      $code=Set-UnifiedButtonAction $item $change.buttonAction
      $eventHashes[$change.name]=ScriptFingerprint $code
     }
     foreach($property in $change.attributes.PSObject.Properties) {
      if($property.Name -eq 'Text') {
       if($change.type -notin @('HmiTextBox','HmiButton')) {throw 'Text unsupported on this item'}
       Set-UnifiedConfiguredText $item $property.Value $ownerProject[0]
      } elseif($property.Name -like '*Color') {
       if([string]$property.Value -notmatch '^#[0-9a-fA-F]{6}$') {throw 'Invalid RGB color'}
       $item.SetAttribute($property.Name,[System.Drawing.ColorTranslator]::FromHtml([string]$property.Value))
      } else {
       $oldValue=$item.GetAttribute($property.Name)
       $item.SetAttribute($property.Name,[Convert]::ChangeType($property.Value,$oldValue.GetType()))
      }
     }
     foreach($property in $change.attributes.PSObject.Properties) {
      if($property.Name -eq 'Text') {
       foreach($localized in $property.Value) {if(@($item.Text.Items | Where-Object {$_.Language -ceq $localized.Language -and $_.Text -ceq $localized.Text}).Count -ne 1) {throw 'Text readback mismatch'}}
      } elseif($property.Name -like '*Color') {
       if($item.GetAttribute($property.Name).ToArgb() -ne [System.Drawing.ColorTranslator]::FromHtml([string]$property.Value).ToArgb()) {throw 'Color readback mismatch'}
      } elseif([long]$item.GetAttribute($property.Name) -ne [long]$property.Value) {throw 'Geometry readback mismatch'}
     }
    }
    $txn.CommitOnDispose()
    } finally { $txn.Dispose() }
    $screen=$software.Screens.Find([string]$request.screen)
    # Acknowledge only after committing, followed by a fresh read.
    $observed=Snapshot $screen
    foreach($key in $eventHashes.Keys) {
     $result=@($observed.items | Where-Object name -CEQ $key)
     if($result.Count -ne 1 -or $result[0].buttonScript -cne $eventHashes[$key]) {throw 'Committed button action verification failed'}
    }
    @{screen=$observed;applied=$true;projectSaved=$false} | ConvertTo-Json -Depth 24 -Compress
    } finally { $exclusive.Dispose() }
   } else {throw 'Unsupported operation'}
  }
 } finally {$portal.Dispose()}
} catch {@{error=$_.Exception.Message;outcome='unknown';retryAllowed=$false} | ConvertTo-Json -Compress;exit 1}
