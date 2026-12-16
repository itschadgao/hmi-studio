# V21 API: HmiIOField.Dynamizations, TagDynamization.Tag / ReadOnly /
# UseIndirectAddressing. Deliberately never modifies an existing dynamization.
function Assert-UnifiedTagBinding($item, $binding, $configuredTagNames) {
 $property = if ($binding.property) { [string]$binding.property } else { 'ProcessValue' }
 if (!(($property -ceq 'ProcessValue' -and (ApiTypeName $item) -ceq 'HmiIOField') -or ($property -ceq 'Visible' -and (ApiTypeName $item) -ceq 'HmiRectangle'))) { throw 'Unexpected native binding target' }
 if (!$binding -or [string]::IsNullOrWhiteSpace([string]$binding.tag)) { throw 'Missing configured HMI tag name' }
 if (@($configuredTagNames | Where-Object { $_ -ceq [string]$binding.tag }).Count -ne 1) { throw 'Configured HMI tag must resolve exactly once' }
 if ($binding.readOnly -isnot [bool]) { throw 'ReadOnly must be explicitly boolean' }
 if ($item.Dynamizations.Find($property)) { throw 'An existing dynamization must be preserved' }
}
function Set-UnifiedTagBinding($item, $binding, $configuredTagNames) {
 Assert-UnifiedTagBinding $item $binding $configuredTagNames
 $types=@([AppDomain]::CurrentDomain.GetAssemblies() | ForEach-Object { try { $_.GetTypes() } catch {} } | Where-Object { $_.Name -ceq 'TagDynamization' -and $_.Namespace -like 'Siemens.Engineering.HmiUnified*' })
 if ($types.Count -ne 1) { throw 'Exact V21 TagDynamization type unavailable' }
 $methods=@($item.Dynamizations.GetType().GetMethods() | Where-Object { $_.Name -ceq 'Create' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType -eq [string] })
 if ($methods.Count -ne 1) { throw 'Exact V21 dynamization Create<T>(string) unavailable' }
 $property = if ($binding.property) { [string]$binding.property } else { 'ProcessValue' }
 $dyn=$methods[0].MakeGenericMethod(@($types[0])).Invoke($item.Dynamizations,@($property))
 $dyn.Tag=[string]$binding.tag
 $dyn.UseIndirectAddressing=$false
 $dyn.ReadOnly=[bool]$binding.readOnly
 $check=$item.Dynamizations.Find($property)
 if (!$check -or !$types[0].IsInstanceOfType($check) -or $check.Tag -cne [string]$binding.tag -or $check.UseIndirectAddressing -or $check.ReadOnly -ne [bool]$binding.readOnly) { throw 'Tag dynamization readback mismatch' }
}

function Set-UnifiedButtonAction($item,$action) {
 if ((ApiTypeName $item) -cne 'HmiButton') {throw 'Button action requires a native HmiButton'}
 $create=@($item.EventHandlers.GetType().GetMethods() | Where-Object {$_.Name -ceq 'Create' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.IsEnum})
 if($create.Count -ne 1) { throw 'Button event creation is unavailable in this SDK' }
 $enum=$create[0].GetParameters()[0].ParameterType
 if(![Enum]::IsDefined($enum,'Tapped')) {throw 'Tapped event is unsupported'}
 $tapped=[Enum]::Parse($enum,'Tapped')
 if($item.EventHandlers.Find($tapped)) {throw 'Existing native event must be preserved'}
 $handler=$create[0].Invoke($item.EventHandlers,@($tapped))
 if($action.kind -ceq 'navigate') {
  $code='HMIRuntime.UI.SysFct.ChangeScreen('+([string]$action.screen | ConvertTo-Json -Compress)+','+([string]$action.window | ConvertTo-Json -Compress)+');'
 } elseif ($action.kind -ceq 'set') {
  if($action.value -isnot [ValueType]) {throw 'Expected a numeric or Boolean value'}
  $code='Tags('+([string]$action.tag | ConvertTo-Json -Compress)+').Write('+($action.value | ConvertTo-Json -Compress)+');'
 } else {throw 'Unsupported button action'}
 $handler.Script.ScriptCode=$code
 if($item.EventHandlers.Find($tapped).Script.ScriptCode -cne $code) {throw 'Button event readback mismatch'}
 return $code
}
