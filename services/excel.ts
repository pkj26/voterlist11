
import * as XLSX from 'xlsx';
import { HeaderData, UPHeaderData } from './gemini';

export interface FileProcessingStat {
    fileName: string;
    totalDataPages: number;
    successfulPages: number;
    status: 'COMPLETE' | 'INCOMPLETE';
}

export type MasterHeaderMap = Record<string, Record<string, HeaderData>>;

export const readMasterExcel = async (file: File): Promise<MasterHeaderMap> => {
    const arrayBuffer = await file.arrayBuffer();
    const workbook = XLSX.read(arrayBuffer);
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const jsonData: any[] = XLSX.utils.sheet_to_json(sheet);
    const map: MasterHeaderMap = {};
    jsonData.forEach(row => {
        const fileName = (row['File Name'] || row['filename'] || "").trim();
        const sectionNo = (row['Sec No'] || row['Section No'] || "1").toString().trim();
        if (!fileName) return;
        if (!map[fileName]) map[fileName] = {};
        map[fileName][sectionNo] = {
            acNo: (row['AC No'] || "").toString(),
            acName: (row['AC Name'] || "").toString(),
            partNo: (row['Part No'] || "").toString(),
            sectionNo: sectionNo,
            sectionName: (row['Sec Name'] || row['Section Name'] || "").toString(),
            pollingStationName: (row['Polling Station Name'] || row['PS Name'] || "").toString(),
            pollingStationAddress: (row['Polling Station Address'] || row['PS Address'] || "").toString(),
            totalVotes: (row['Total Vote'] || "").toString()
        };
    });
    return map;
};

export const saveToExcelFromHtml = (htmlPages: {file: string, page: number, content: string}[], fileStats: FileProcessingStat[], masterHeaderMap?: MasterHeaderMap, fileName: string = "VoterData.xlsx") => {
    const workbook = XLSX.utils.book_new();
    const headers = [
        "AC Name", "Part No", "Section No", "PS Name", "PS Address",
        "Serial No", "Voter ID", "Name", "Relation Name", "House No", "Age", "Gender", "Status", "Source File", "Page"
    ];
    const allData: any[] = [];
    const parser = new DOMParser();

    htmlPages.sort((a,b) => a.file.localeCompare(b.file) || a.page - b.page).forEach(item => {
        const doc = parser.parseFromString(item.content, 'text/html');
        const rows = doc.querySelectorAll('tr');

        rows.forEach(row => {
            const cells = row.querySelectorAll('td');
            if (cells.length < 5) return;
            
            const rowData: any = {};
            headers.forEach((h, i) => {
                if (i < 13) {
                    rowData[h] = cells[i]?.textContent?.trim() || "-";
                }
            });
            rowData["Source File"] = item.file;
            rowData["Page"] = item.page;
            allData.push(rowData);
        });
    });

    const sheet = XLSX.utils.json_to_sheet(allData, { header: headers });
    XLSX.utils.book_append_sheet(workbook, sheet, "Voter Data");
    XLSX.writeFile(workbook, fileName);
};

export const saveUPToExcelFromHtml = (
    htmlPages: {file: string, page: number, content: string}[],
    fileStats: FileProcessingStat[],
    upHeaderMap: Record<string, UPHeaderData>,
    fileName: string = "UP_VoterData.xlsx"
) => {
    const workbook = XLSX.utils.book_new();
    // Adjusted headers: Removed RelType
    const headers = [
        "1. पार्ट हैडर", "2. निर्वाचक नामावली की पार्ट सं०", "3. भाग में क्रम संख्या", 
        "4. निर्वाचक का नाम", "5. संबंधी ka नाम",
        "6. pata", "7. ling", "8. janm tithi", "9. EPIC", "Page No" 
    ];
    const allData: any[] = [];
    const parser = new DOMParser();

    htmlPages.sort((a, b) => a.file.localeCompare(b.file) || a.page - b.page).forEach(item => {
        if (item.content.includes("FAILED")) return;
        const headerInfo = upHeaderMap[item.file] || { partHeader: "", partNo: "" };
        const doc = parser.parseFromString(item.content, 'text/html');
        const rows = doc.querySelectorAll('tr');

        rows.forEach(row => {
            const cells = row.querySelectorAll('td');
            if (cells.length < 5) return;

            const rowData: any = {};
            rowData[headers[0]] = headerInfo.partHeader || "-";
            rowData[headers[1]] = headerInfo.partNo || "-"; 
            rowData[headers[2]] = cells[0]?.textContent?.trim() || "-"; 
            rowData[headers[3]] = cells[1]?.textContent?.trim() || "-";
            rowData[headers[4]] = cells[2]?.textContent?.trim() || "-"; // RelName
            rowData[headers[5]] = cells[3]?.textContent?.trim() || "-"; // Pata
            rowData[headers[6]] = cells[4]?.textContent?.trim() || "-"; // Ling
            rowData[headers[7]] = cells[5]?.textContent?.trim() || "-"; // DOB
            rowData[headers[8]] = cells[6]?.textContent?.trim() || "-"; // EPIC
            rowData["Page No"] = item.page;
            allData.push(rowData);
        });
    });

    const mainSheet = XLSX.utils.json_to_sheet(allData, { header: headers });
    XLSX.utils.book_append_sheet(workbook, mainSheet, "UP_Data");
    XLSX.writeFile(workbook, fileName);
}
