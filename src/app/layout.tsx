
import "./globals.css";
import "katex/dist/katex.min.css";
import "react-pdf/dist/Page/TextLayer.css";
import "react-pdf/dist/Page/AnnotationLayer.css";
import { AutomaticBackupScheduler } from "@/components/common/AutomaticBackupScheduler";
import { FeedbackProvider } from "@/components/common/FeedbackProvider";
import { MobileBridgeScheduler } from "@/components/common/MobileBridgeScheduler";
import { DisplayPreferencesBootstrap } from "@/components/common/DisplayPreferences";



export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (

        <DisplayPreferencesBootstrap>
          <FeedbackProvider>
            <AutomaticBackupScheduler />
            <MobileBridgeScheduler />
            {children}
          </FeedbackProvider>
        </DisplayPreferencesBootstrap>

  );
}
