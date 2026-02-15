using System.Configuration;
using System.Data;
using System.Windows;
using AIChat.App.Services;
using Application = System.Windows.Application;

namespace AIChat.App;

/// <summary>
/// Interaction logic for App.xaml
/// </summary>
public partial class App : Application
{
	protected override void OnStartup(StartupEventArgs e)
	{
		base.OnStartup(e);

		DispatcherUnhandledException += (_, args) =>
		{
			LocalLogger.Error("DispatcherUnhandledException", args.Exception);
		};

		AppDomain.CurrentDomain.UnhandledException += (_, args) =>
		{
			if (args.ExceptionObject is Exception ex)
			{
				LocalLogger.Error("AppDomain.UnhandledException", ex);
			}
			else
			{
				LocalLogger.Error($"AppDomain.UnhandledException non-exception: {args.ExceptionObject}");
			}
		};

		TaskScheduler.UnobservedTaskException += (_, args) =>
		{
			LocalLogger.Error("TaskScheduler.UnobservedTaskException", args.Exception);
		};
	}
}

