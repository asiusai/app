"""Run the native startup test in a new simulator, then restore generated files."""
import contextlib
import hashlib
import json
import os
import pathlib
import plistlib
import shutil
import subprocess
import tempfile

root = pathlib.Path(__file__).resolve().parents[1]
project = root / 'ios/App/App.xcodeproj'
project_file = project / 'project.pbxproj'
original = project_file.read_bytes()
data = json.loads(subprocess.check_output(['plutil', '-convert', 'json', '-o', '-', str(project_file)]))
objects = data['objects']


def add(name, value):
    identifier = hashlib.sha256(('asius-ui-test:' + name).encode()).hexdigest()[:24].upper()
    objects[identifier] = value
    return identifier


source = add('source', dict(isa='PBXFileReference', lastKnownFileType='sourcecode.swift', path=str(root / 'native/ios/UITests/LaunchTests.swift'), sourceTree='<absolute>'))
build = add('build', dict(isa='PBXBuildFile', fileRef=source))
product = add('product', dict(isa='PBXFileReference', explicitFileType='wrapper.cfbundle', path='LaunchTests.xctest', sourceTree='BUILT_PRODUCTS_DIR'))
sources = add('sources', dict(isa='PBXSourcesBuildPhase', buildActionMask='2147483647', files=[build], runOnlyForDeploymentPostprocessing='0'))
settings = dict(PRODUCT_BUNDLE_IDENTIFIER='ai.asius.launchtests', PRODUCT_NAME='$(TARGET_NAME)', SWIFT_VERSION='5.0', IPHONEOS_DEPLOYMENT_TARGET='15.0', TARGETED_DEVICE_FAMILY='1,2', GENERATE_INFOPLIST_FILE='YES', CODE_SIGN_STYLE='Automatic', TEST_TARGET_NAME='App', LD_RUNPATH_SEARCH_PATHS=['$(inherited)', '@executable_path/Frameworks', '@loader_path/Frameworks'])
configuration = add('Debug', dict(isa='XCBuildConfiguration', name='Debug', buildSettings=settings))
configurations = add('configurations', dict(isa='XCConfigurationList', buildConfigurations=[configuration], defaultConfigurationIsVisible='0', defaultConfigurationName='Debug'))
target = add('target', dict(isa='PBXNativeTarget', name='LaunchTests', productName='LaunchTests', productType='com.apple.product-type.bundle.ui-testing', productReference=product, buildConfigurationList=configurations, buildPhases=[sources], dependencies=[], buildRules=[]))
main = objects[data['rootObject']]
app_target = next(key for key in main['targets'] if objects[key].get('productType') == 'com.apple.product-type.application')
main['targets'].append(target)
main.setdefault('attributes', {}).setdefault('TargetAttributes', {})[target] = dict(TestTargetID=app_target)
objects[main['mainGroup']]['children'].append(source)
objects[main['productRefGroup']]['children'].append(product)
reference = f'<BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="{target}" BuildableName="LaunchTests.xctest" BlueprintName="LaunchTests" ReferencedContainer="container:App.xcodeproj"/>'
app_reference = f'<BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="{app_target}" BuildableName="App.app" BlueprintName="App" ReferencedContainer="container:App.xcodeproj"/>'
scheme = project / 'xcshareddata/xcschemes/LaunchTests.xcscheme'
if scheme.exists():
    raise RuntimeError('LaunchTests scheme already exists')
simulator = None
try:
    runtimes = json.loads(subprocess.check_output(['xcrun', 'simctl', 'list', 'runtimes', '-j']))['runtimes']
    requested_runtime = os.environ.get('IOS_SMOKE_RUNTIME')
    available = [item for item in runtimes if item.get('isAvailable') and '.iOS-' in item['identifier']]
    if requested_runtime:
        runtime = next((item for item in available if item['identifier'] == requested_runtime), None)
        if runtime is None:
            raise RuntimeError(f'Required iOS simulator runtime is unavailable: {requested_runtime}')
    else:
        runtime = max(available, key=lambda item: tuple(map(int, item['version'].split('.'))))
    devices = json.loads(subprocess.check_output(['xcrun', 'simctl', 'list', 'devices', 'available', '-j']))['devices'][runtime['identifier']]
    phone = next(item for item in devices if item['name'].startswith('iPhone'))
    simulator = subprocess.check_output(['xcrun', 'simctl', 'create', 'Asius startup check', phone['deviceTypeIdentifier'], runtime['identifier']], text=True).strip()
    subprocess.run(['xcrun', 'simctl', 'boot', simulator], check=True)
    subprocess.run(['xcrun', 'simctl', 'bootstatus', simulator, '-b'], check=True)
    project_file.write_bytes(plistlib.dumps(data, sort_keys=False))
    scheme.parent.mkdir(parents=True, exist_ok=True)
    scheme.write_text(f'''<?xml version="1.0" encoding="UTF-8"?>
<Scheme version="1.3"><BuildAction buildImplicitDependencies="YES"><BuildActionEntries>
<BuildActionEntry buildForTesting="YES">{app_reference}</BuildActionEntry>
<BuildActionEntry buildForTesting="YES">{reference}</BuildActionEntry>
</BuildActionEntries></BuildAction><TestAction buildConfiguration="Debug" shouldUseLaunchSchemeArgsEnv="YES"><Testables><TestableReference skipped="NO">{reference}</TestableReference></Testables></TestAction></Scheme>''')
    derived_path = os.environ.get('IOS_SMOKE_DERIVED_DATA')
    derived_directory = contextlib.nullcontext(derived_path) if derived_path else tempfile.TemporaryDirectory(prefix='asius-ios-smoke-')
    with derived_directory as derived:
        try:
            subprocess.run(['xcodebuild', '-project', str(project), '-scheme', 'LaunchTests', '-destination', f'platform=iOS Simulator,id={simulator}', '-derivedDataPath', derived, '-resultBundlePath', str(root / 'ios' / f'Smoke-{simulator}.xcresult'), 'CODE_SIGNING_ALLOWED=YES', 'CODE_SIGN_IDENTITY=-', 'COMPILER_INDEX_STORE_ENABLE=NO', '-collect-test-diagnostics', 'never', 'test'], check=True)
        except subprocess.CalledProcessError:
            # Preserve host and simulator GPU failures before deleting the simulator.
            diagnostics = root / 'ios' / f'Smoke-{simulator}-diagnostics'
            diagnostics.mkdir(exist_ok=True)
            reports = [
                pathlib.Path.home() / 'Library/Logs/DiagnosticReports',
                pathlib.Path.home() / f'Library/Developer/CoreSimulator/Devices/{simulator}/data/Library/Logs/CrashReporter',
            ]
            for index, directory in enumerate(reports):
                for pattern in ('SimMetalHost*', 'com.apple.WebKit*', 'WebKit*', 'App-*'):
                    for report in directory.glob(pattern):
                        if report.is_file():
                            shutil.copy2(report, diagnostics / f'{index}-{report.name}')
            with (diagnostics / 'host-gpu.log').open('w') as log:
                subprocess.run(['log', 'show', '--last', '5m', '--style', 'compact', '--predicate', 'process == "SimMetalHost" OR process == "com.apple.WebKit.GPU"'], stdout=log, stderr=subprocess.STDOUT, timeout=30, check=False)
            raise
finally:
    project_file.write_bytes(original)
    scheme.unlink(missing_ok=True)
    if simulator:
        subprocess.run(['xcrun', 'simctl', 'delete', simulator], check=True)
