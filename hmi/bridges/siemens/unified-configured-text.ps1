# Siemens V21: Accessing button properties, multilingual ToolTipText example.
# https://docs.tia.siemens.cloud/r/en-us/v21/functions-for-accessing-the-data-of-an-hmi-unified-device/hmisoftware/screens/screenitems/elements/accessing-button-properties
# Resolve the existing project Language object. Never synthesize Language strings
# or add configured project languages as a side effect of an object text edit.
function Set-UnifiedConfiguredText($item, $localizedValues, $project) {
 foreach($localized in $localizedValues) {
  $culture=[System.Globalization.CultureInfo]::GetCultureInfo([string]$localized.Language)
  $language=$project.LanguageSettings.Languages.Find($culture)
  if(!$language) {throw 'Requested language is not configured in the engineering project'}
  $entry=$item.Text.Items.Find($language)
  if(!$entry) {throw 'Requested multilingual text item is unavailable'}
  $entry.Text=[string]$localized.Text
  if($item.Text.Items.Find($language).Text -cne [string]$localized.Text) {throw 'Configured language text readback mismatch'}
 }
}
function Assert-UnifiedInteractionPayload($change) {
 foreach($property in $change.PSObject.Properties) {
  if($property.Name -notin @('name','type','create','attributes','binding','ioFieldType','buttonAction')) {
   throw 'Unsupported change field: event actions and status mappings require verified V21 engineering APIs'
  }
 }
}
